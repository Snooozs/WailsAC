// Collects every English UI string of the panel into lib/i18n/source.json.
//
// The panel keeps its English texts in the components (tests in this repo and in the Discord bot read
// them from there). Other languages are applied at runtime by lib/i18n/dom-translator.ts, which looks
// a rendered text up by its English wording. This script produces the list of those wordings, so a
// dictionary can be checked against it: a key that is not in the list can never match anything.
//
//   node scripts/i18n/extract-strings.mjs           write lib/i18n/source.json
//   node scripts/i18n/extract-strings.mjs --check   exit 1 when the file is out of date
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const WEB_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const OUT_FILE = path.join(WEB_ROOT, "lib", "i18n", "source.json");
const ROOTS = ["app", "components", "lib", "hooks"];

// Not translated by the runtime layer: the landing page has its own two language versions, legal
// texts stay in their original wording, and data files are not UI.
const EXCLUDED = [
  /^app\/page\.tsx$/,
  /^app\/de\//,
  /^app\/tos\//,
  /^app\/privacy\//,
  /^app\/dashboard\/tos\//,
  /^app\/(layout|robots|sitemap|manifest)\.tsx?$/,
  /^components\/landing\//,
  /^lib\/(tos-content|privacy-content|seo|site-links|trial|content-security-policy)\.ts$/,
  /^lib\/gta-/,
  /^lib\/i18n\//,
  /^lib\/(map|map3d|globe|webrtc)\/.*(shaders|world|terrain|lighting)/,
  /\.test\.tsx?$/,
  /\.d\.ts$/,
];

// Attributes and object keys whose string value is never shown to a person.
const SILENT_NAMES = new Set([
  "className", "class", "href", "src", "id", "key", "variant", "size", "type", "name", "htmlFor", "role",
  "rel", "target", "side", "align", "value", "defaultValue", "queryKey", "method", "mode", "color", "fill",
  "stroke", "d", "viewBox", "style", "dataKey", "accept", "autoComplete", "inputMode", "pattern", "as",
  "orientation", "position", "theme", "attribute", "defaultTheme", "forcedTheme", "path", "url", "icon",
  "kind", "status", "severity", "event", "channel", "field", "column", "sortKey", "tab", "section", "slot",
  "displayName", "lang", "locale", "timeZone", "format", "encoding", "credentials", "cache", "referrerPolicy",
  "crossOrigin", "loading", "decoding", "preload", "wrap", "dir", "scope", "htmlType", "testId", "data-testid",
  "data-slot", "data-state", "tone", "intent", "direction", "anchor", "environment", "subsets", "variable",
]);
const SILENT_CALLS = new Set([
  "cn", "cva", "clsx", "twMerge", "require", "fetch", "apiFetch", "request", "addEventListener",
  "removeEventListener", "querySelector", "querySelectorAll", "getElementById", "createElement", "setAttribute",
  "getAttribute", "getItem", "setItem", "removeItem", "push", "replace", "prefetch", "startsWith", "endsWith",
  "includes", "indexOf", "split", "join", "match", "test", "localeCompare", "toLocaleString",
  "toLocaleDateString", "toLocaleTimeString", "useRouter", "usePathname", "Symbol", "Error", "TypeError",
  "RangeError", "invariant", "getContext", "postMessage",
]);
const CODE_TAGS = new Set(["code", "pre", "kbd", "samp", "CodeBlock", "script", "style"]);

const ENTITIES = { "&apos;": "'", "&#39;": "'", "&quot;": '"', "&amp;": "&", "&lt;": "<", "&gt;": ">", "&nbsp;": " ", "&rarr;": "→", "&larr;": "←", "&mdash;": "—", "&ndash;": "–", "&hellip;": "…", "&middot;": "·" };
function decodeEntities(text) {
  return text.replace(/&[a-z#0-9]+;/gi, (entity) => ENTITIES[entity] ?? entity);
}

export function normalize(text) {
  return text.replace(/\s+/g, " ").trim();
}

const UTILITY_TOKEN = /^(?:[a-z0-9]+:)*-?[a-z0-9]+(?:-[a-z0-9\[\]().\/%#,_]+)*$/;

/** Text a person reads, as opposed to an identifier, a class list, a path or a format string. */
export function isProse(text) {
  if (text.length < 2 || text.length > 600) return false;
  if (!/[A-Za-z]{2}/.test(text)) return false;
  if (/^[A-Z0-9_]+$/.test(text) && text.includes("_")) return false;
  if (/^(?:https?:|wss?:|mailto:|\/|\.\/|\.\.\/|#|@|data:)/.test(text)) return false;
  if (/^[\w.-]+\.(?:tsx?|jsx?|json|png|jpe?g|webp|svg|css|lua|cfg|txt|zip|mp4|webm)$/i.test(text)) return false;
  // a date-fns format such as "MMM d, yyyy HH:mm" is handed to format(), it is never shown
  if (/(?:yyyy|MMM|HH:mm)/.test(text) && /^[yMdHhmsaE\s,.:\/'-]+$/.test(text)) return false;
  const words = text.split(" ");
  if (words.length === 1) {
    // one word: a label like "Account", not an identifier like "serverId", "NoClip" or "text/plain"
    if (!/^[A-Z][a-z]+[.:!?…]?$/.test(text) && !/^[A-Z][a-z]+(?:-[a-z]+)+$/.test(text)) return false;
    return true;
  }
  if (words.every((word) => UTILITY_TOKEN.test(word))) return false;
  // a sentence or a label: starts with a capital letter, a digit, a quote or a bracket
  if (!/^["'(\[“]?[A-Z0-9]/.test(text) && !/[.!?:]$/.test(text)) return false;
  if (/[{}<>=;]|\$\(|=>|\|\||&&/.test(text)) return false;
  return true;
}

function propertyName(node) {
  if (!node) return null;
  if (ts.isIdentifier(node) || ts.isStringLiteral(node)) return node.text;
  return null;
}

function calleeName(expression) {
  if (ts.isIdentifier(expression)) return expression.text;
  if (ts.isPropertyAccessExpression(expression)) return expression.name.text;
  return null;
}

/** Whether a string at this position can reach the screen. */
function isSilentPosition(node) {
  let child = node;
  let parent = node.parent;
  while (parent) {
    if (ts.isImportDeclaration(parent) || ts.isExportDeclaration(parent) || ts.isExternalModuleReference(parent)) return true;
    if (ts.isLiteralTypeNode(parent) || ts.isTypeNode(parent)) return true;
    if (ts.isJsxAttribute(parent)) {
      const name = parent.name.getText();
      return SILENT_NAMES.has(name) || name.startsWith("data-") || /^on[A-Z]/.test(name);
    }
    if (ts.isPropertyAssignment(parent)) {
      if (parent.name === child) return true;
      const name = propertyName(parent.name);
      if (name && SILENT_NAMES.has(name)) return true;
    }
    if (ts.isCallExpression(parent) && parent.expression !== child) {
      if (ts.isPropertyAccessExpression(parent.expression) && parent.expression.expression.getText() === "console") return true;
      const name = calleeName(parent.expression);
      if (name && SILENT_CALLS.has(name)) return true;
    }
    if (ts.isNewExpression(parent)) {
      const name = calleeName(parent.expression);
      if (name && SILENT_CALLS.has(name)) return true;
    }
    if (ts.isBinaryExpression(parent)) {
      const kind = parent.operatorToken.kind;
      if (kind === ts.SyntaxKind.EqualsEqualsEqualsToken || kind === ts.SyntaxKind.ExclamationEqualsEqualsToken
        || kind === ts.SyntaxKind.EqualsEqualsToken || kind === ts.SyntaxKind.ExclamationEqualsToken
        || kind === ts.SyntaxKind.InKeyword) return true;
    }
    if (ts.isCaseClause(parent) && parent.expression === child) return true;
    if (ts.isElementAccessExpression(parent) && parent.argumentExpression === child) return true;
    if (ts.isExpressionStatement(parent) && ts.isSourceFile(parent.parent)) return true; // "use client"
    if (ts.isTypeOfExpression(parent)) return true;
    if (ts.isJsxExpression(parent) || ts.isJsxElement(parent) || ts.isJsxFragment(parent)) return false;
    if (ts.isFunctionLike(parent) || ts.isSourceFile(parent) || ts.isVariableStatement(parent)) return false;
    child = parent;
    parent = parent.parent;
  }
  return false;
}

function templatePattern(node) {
  let pattern = node.head.text;
  node.templateSpans.forEach((span, index) => {
    pattern += `{${index}}${span.literal.text}`;
  });
  return normalize(pattern);
}

function isProsePattern(pattern) {
  const literal = normalize(pattern.replace(/\{\d+\}/g, " "));
  if (!/[A-Za-z]{3}/.test(literal)) return false;
  if (!literal.includes(" ") && !/^[A-Z][a-z]{2,}/.test(literal)) return false;
  if (/[{}<>=;\/\\]|=>|\|\||&&|^\W*$/.test(literal)) return false;
  const words = literal.split(" ").filter(Boolean);
  if (words.every((word) => UTILITY_TOKEN.test(word)) && !/[.!?:]$/.test(literal)) return false;
  if (!/^\W*[A-Z0-9]/.test(normalize(pattern).replace(/^(?:\{\d+\}\s*)+/, "X")) && !/[.!?]$/.test(literal)) {
    // lower-case fragments are kept only when they read like words around a value: "{0} players online"
    if (!/^(?:\{\d+\}[ ,]*)+[a-z]+(?: [a-z()]+)*[.!?]?$/.test(normalize(pattern))) return false;
  }
  return true;
}

function walkFiles(directory, found) {
  if (!fs.existsSync(directory)) return;
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
      walkFiles(full, found);
    } else if (/\.tsx?$/.test(entry.name)) {
      const relative = path.relative(WEB_ROOT, full).split(path.sep).join("/");
      if (!EXCLUDED.some((pattern) => pattern.test(relative))) found.push([relative, full]);
    }
  }
}

export function extract() {
  const files = [];
  for (const root of ROOTS) walkFiles(path.join(WEB_ROOT, root), files);
  files.sort((a, b) => a[0].localeCompare(b[0]));
  const strings = new Set();
  const patterns = new Set();
  for (const [relative, full] of files) {
    const source = ts.createSourceFile(relative, fs.readFileSync(full, "utf8"), ts.ScriptTarget.Latest, true,
      relative.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    const visit = (node) => {
      if (ts.isJsxText(node)) {
        const text = normalize(decodeEntities(node.text));
        const owner = node.parent && ts.isJsxElement(node.parent) ? node.parent.openingElement.tagName.getText() : "";
        if (CODE_TAGS.has(owner)) {
          // the runtime layer never translates inside code
        } else if (/[A-Za-z]{2}/.test(text) && text.length <= 600 && !/^[{}()\[\];,.:|/\\-]+$/.test(text)) strings.add(text);
      } else if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
        const text = normalize(node.text);
        if (isProse(text) && !isSilentPosition(node)) strings.add(text);
      } else if (ts.isTemplateExpression(node)) {
        const pattern = templatePattern(node);
        if (pattern.length <= 400 && isProsePattern(pattern) && !isSilentPosition(node)) patterns.add(pattern);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return {
    strings: [...strings].sort((a, b) => a.localeCompare(b, "en")),
    patterns: [...patterns].sort((a, b) => a.localeCompare(b, "en")),
  };
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  const result = extract();
  const serialized = `${JSON.stringify(result, null, 1)}\n`;
  if (process.argv.includes("--check")) {
    const current = fs.existsSync(OUT_FILE) ? fs.readFileSync(OUT_FILE, "utf8").replace(/\r\n/g, "\n") : "";
    if (current !== serialized) {
      console.error("lib/i18n/source.json is out of date: run `npm run i18n:extract` in Panel/apps/web.");
      process.exit(1);
    }
    console.log(`i18n source list is current (${result.strings.length} strings, ${result.patterns.length} patterns).`);
  } else {
    fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true });
    fs.writeFileSync(OUT_FILE, serialized);
    console.log(`wrote ${result.strings.length} strings and ${result.patterns.length} patterns to lib/i18n/source.json`);
  }
}
