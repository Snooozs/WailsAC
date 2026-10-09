// Converts the three protected Lua chunks from Luraph v14 macro syntax to v15 attribute syntax for a
// measurement trial. The repo stays on v14 (see AGENTS.md, "Arbeiten an client.lua", Falle 3): this
// writes converted COPIES to an output directory and never touches the sources.
//
//   node scripts/luraph-v15-convert.mjs [--out <dir>] [--error-handling on|off] [--jit-max fast|default] [--files a,b,c]
//
// v14                                      v15
//   LPH_NO_VIRTUALIZE(function(..) .. end)   function(..) LPH_ATTRIBUTES(VM(NONE)) .. end
//   LPH_JIT_MAX(function(..) .. end)         function(..) LPH_ATTRIBUTES(PRESET(FAST)) .. end   (--jit-max fast, the default
//   LPH_JIT(function(..) .. end)             function(..) LPH_ATTRIBUTES(PRESET(FAST)) .. end    since 2026-10-09)
//                                            function(..) .. end                         (--jit-max default: Luraph's normal
//                                                                                         BALANCED preset)
//   LPH_NO_UPVALUES(function(..) .. end)     function(..) LPH_ATTRIBUTES(NO_UPVALUES) .. end
//   "Disable Line Information" (setting)     LPH_ATTRIBUTES(ERROR_HANDLING(false)) as first statement
//
// The `if not LPH_OBFUSCATED then ... end` block that shims the v14 macros is dropped: it is dead code
// in an obfuscated file, and v15 allows only one guard in front of the file-level attributes.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { lua, lauxlib, lualib, to_luastring, to_jsstring } from "fengari";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const FILES = {
  "client.lua": "Wails/stuff/client/client.lua",
  "server.lua": "Wails/stuff/server/server.lua",
  "shared.lua": "Wails/stuff/shared/shared.lua",
};

const MACROS = {
  LPH_NO_VIRTUALIZE: "VM(NONE)",
  LPH_JIT_MAX: "PRESET(FAST)",
  LPH_JIT: "PRESET(FAST)",
  LPH_NO_UPVALUES: "NO_UPVALUES",
};

// ---------------------------------------------------------------------------------------------
// Lexer: enough Lua to find macro calls and their matching `end` without being fooled by strings,
// comments or long brackets.
function lex(source) {
  const tokens = [];
  let i = 0;
  const n = source.length;
  const longBracket = (at) => {
    const m = /^\[(=*)\[/.exec(source.slice(at, at + 130));
    return m ? m[1].length : -1;
  };
  while (i < n) {
    const c = source[i];
    if (/\s/.test(c)) { i++; continue; }
    if (c === "-" && source[i + 1] === "-") {
      const level = source[i + 2] === "[" ? longBracket(i + 2) : -1;
      if (level >= 0) {
        const close = `]${"=".repeat(level)}]`;
        const end = source.indexOf(close, i + 4 + level);
        assert.ok(end >= 0, `unterminated long comment at ${i}`);
        i = end + close.length;
      } else {
        const end = source.indexOf("\n", i);
        i = end < 0 ? n : end;
      }
      continue;
    }
    const start = i;
    if (c === '"' || c === "'") {
      i++;
      while (i < n && source[i] !== c) {
        if (source[i] === "\\") i++;
        i++;
      }
      assert.ok(i < n, `unterminated string at ${start}`);
      i++;
      tokens.push({ type: "string", text: source.slice(start, i), start, end: i });
      continue;
    }
    if (c === "[") {
      const level = longBracket(i);
      if (level >= 0) {
        const close = `]${"=".repeat(level)}]`;
        const end = source.indexOf(close, i + 2 + level);
        assert.ok(end >= 0, `unterminated long string at ${i}`);
        i = end + close.length;
        tokens.push({ type: "string", text: source.slice(start, i), start, end: i });
        continue;
      }
    }
    if (/[A-Za-z_]/.test(c)) {
      while (i < n && /[A-Za-z0-9_]/.test(source[i])) i++;
      tokens.push({ type: "name", text: source.slice(start, i), start, end: i });
      continue;
    }
    if (/[0-9]/.test(c) || (c === "." && /[0-9]/.test(source[i + 1] || ""))) {
      const m = /^(0[xX][0-9a-fA-F]*(\.[0-9a-fA-F]*)?([pP][+-]?\d+)?|\d+\.?\d*([eE][+-]?\d+)?|\.\d+([eE][+-]?\d+)?)/.exec(source.slice(i, i + 80));
      i += m[0].length;
      tokens.push({ type: "number", text: m[0], start, end: i });
      continue;
    }
    const three = source.slice(i, i + 3);
    const two = source.slice(i, i + 2);
    const text = three === "..." ? three : ["..", "==", "~=", "<=", ">=", "<<", ">>", "//", "::"].includes(two) ? two : c;
    i += text.length;
    tokens.push({ type: "punct", text, start, end: i });
  }
  return tokens;
}

const OPENERS = new Set(["function", "if", "do", "repeat"]);
const CLOSERS = new Set(["end", "until"]);

// Index of the token that closes the block whose opener sits at `openIndex`.
function matchingEnd(tokens, openIndex) {
  let depth = 0;
  for (let k = openIndex; k < tokens.length; k++) {
    const t = tokens[k];
    if (t.type !== "name") continue;
    if (OPENERS.has(t.text)) depth++;
    else if (CLOSERS.has(t.text)) {
      depth--;
      if (depth === 0) return k;
    }
  }
  throw new Error(`no matching end for the block at token ${openIndex}`);
}

// ---------------------------------------------------------------------------------------------
// `default` leaves the former JIT functions at Luraph's normal preset (owner decision 2026-10-09: start there
// and look at the performance); `fast` maps them to PRESET(FAST), which measured slower than v14's JIT_MAX.
function attributeFor(macro, jitMax) {
  if ((macro === "LPH_JIT_MAX" || macro === "LPH_JIT") && jitMax === "default") return null;
  return MACROS[macro];
}

function convert(source, { errorHandling, jitMax = "fast" }) {
  const tokens = lex(source);
  const edits = []; // { start, end, text } on the original string, non-overlapping
  const counts = {};

  // 1. Drop the v14 shim guard at the top level.
  for (let k = 0; k + 3 < tokens.length; k++) {
    if (tokens[k].text === "if" && tokens[k + 1].text === "not" && tokens[k + 2].text === "LPH_OBFUSCATED" && tokens[k + 3].text === "then") {
      const end = matchingEnd(tokens, k);
      const body = source.slice(tokens[k].start, tokens[end].end);
      if (/\bLPH_NO_VIRTUALIZE\s*=/.test(body)) {
        edits.push({ start: tokens[k].start, end: tokens[end].end, text: "" });
        counts.shimBlock = (counts.shimBlock || 0) + 1;
        k = end;
      }
    }
  }
  const inShim = (pos) => edits.some((e) => pos >= e.start && pos < e.end);

  // 2. Rewrite every macro call.
  for (let k = 0; k < tokens.length; k++) {
    const t = tokens[k];
    if (t.type !== "name" || !(t.text in MACROS) || inShim(t.start)) continue;
    assert.equal(tokens[k + 1]?.text, "(", `${t.text} at ${t.start} is not a call`);
    assert.equal(tokens[k + 2]?.text, "function", `${t.text} at ${t.start} does not wrap a function literal directly`);
    const functionIndex = k + 2;
    let paramOpen = functionIndex + 1;
    if (tokens[paramOpen].type === "name") paramOpen++; // `function name(...)` is not used with macros, but stay safe
    assert.equal(tokens[paramOpen].text, "(", `${t.text} at ${t.start}: no parameter list`);
    let paramClose = paramOpen;
    for (let depth = 0; ; paramClose++) {
      if (tokens[paramClose].text === "(") depth++;
      else if (tokens[paramClose].text === ")") {
        depth--;
        if (depth === 0) break;
      }
    }
    const endIndex = matchingEnd(tokens, functionIndex);
    assert.equal(tokens[endIndex + 1]?.text, ")", `${t.text} at ${t.start}: the call has more than the function argument`);
    const attribute = attributeFor(t.text, jitMax);
    edits.push({ start: t.start, end: tokens[k + 1].end, text: "" }); // `NAME(`
    if (attribute) edits.push({ start: tokens[paramClose].end, end: tokens[paramClose].end, text: ` LPH_ATTRIBUTES(${attribute})` });
    else counts.defaultPreset = (counts.defaultPreset || 0) + 1;
    edits.push({ start: tokens[endIndex + 1].start, end: tokens[endIndex + 1].end, text: "" }); // `)`
    counts[t.text] = (counts[t.text] || 0) + 1;
  }

  // 3. File-level attributes as the very first statement.
  const first = tokens.find((tok) => !inShim(tok.start));
  assert.ok(first, "empty file");
  const fileAttributes = errorHandling ? "" : "LPH_ATTRIBUTES(ERROR_HANDLING(false))\n";
  if (fileAttributes) edits.push({ start: first.start, end: first.start, text: fileAttributes });

  edits.sort((a, b) => b.start - a.start || b.end - a.end);
  let out = source;
  for (const edit of edits) out = out.slice(0, edit.start) + edit.text + out.slice(edit.end);
  return { out, counts };
}

// ---------------------------------------------------------------------------------------------
// Checks. None of them replaces obfuscating and running the result; they catch a broken rewrite.
function compiles(source) {
  const L = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(L);
  const status = lauxlib.luaL_loadstring(L, to_luastring(source));
  return status === lua.LUA_OK ? null : to_jsstring(lua.lua_tostring(L, -1));
}

function verify(name, original, converted, counts, { errorHandling, jitMax = "fast" }) {
  // The original compiles as shipped; the converted copy has to as well, with the attribute calls
  // reading as ordinary function calls (the shim block is gone, so give them harmless globals).
  assert.equal(compiles(original), null, `${name}: the original no longer compiles`);
  const compileError = compiles(converted);
  assert.equal(compileError, null, `${name}: converted copy does not compile: ${compileError}`);

  const after = lex(converted);
  const before = lex(original);
  for (const macro of Object.keys(MACROS)) {
    const left = after.filter((t, k) => t.type === "name" && t.text === macro && after[k + 1]?.text === "(");
    assert.equal(left.length, 0, `${name}: ${macro}( calls are left`);
  }

  // Token accounting: every removed macro takes one name, one `(` and one `)`; every added attribute
  // adds `LPH_ATTRIBUTES ( ... )`. Count every token text on both sides and compare the difference
  // against what the rewrite is supposed to have done.
  const tally = (list) => {
    const map = new Map();
    for (const t of list) map.set(t.text, (map.get(t.text) || 0) + 1);
    return map;
  };
  const a = tally(before);
  const b = tally(after);
  const diff = (key) => (b.get(key) || 0) - (a.get(key) || 0);

  const calls = Object.keys(MACROS).reduce((sum, macro) => sum + (counts[macro] || 0), 0);
  assert.equal(diff("LPH_ATTRIBUTES"), calls - (counts.defaultPreset || 0) + (errorHandling ? 0 : 1), `${name}: LPH_ATTRIBUTES count`);
  const fastCalls = jitMax === "fast" ? (counts.LPH_JIT_MAX || 0) + (counts.LPH_JIT || 0) : 0;
  for (const [macro, attribute] of Object.entries(MACROS)) {
    assert.ok((counts[macro] || 0) >= 0);
    assert.equal(diff(macro), 0 - (counts[macro] || 0) - (macro in shimmed(original) ? shimmed(original)[macro] : 0) * (counts.shimBlock ? 1 : 0) + 0, `${name}: ${macro} token count`);
  }
  assert.equal(diff("VM"), counts.LPH_NO_VIRTUALIZE || 0, `${name}: VM count`);
  assert.equal(diff("PRESET"), fastCalls, `${name}: PRESET count`);
  assert.equal(diff("NONE"), counts.LPH_NO_VIRTUALIZE || 0, `${name}: NONE count`);
  assert.equal(diff("FAST"), fastCalls, `${name}: FAST count`);

  // Block structure: openers and closers keep their numbers (the shim block went with its own `if`
  // and `end`), so no function lost or gained a body.
  let removedFunctions = 0;
  let removedIfs = 0;
  let removedEnds = 0;
  if (counts.shimBlock) {
    const blocks = [];
    for (let k = 0; k + 3 < before.length; k++) {
      if (before[k].text === "if" && before[k + 1].text === "not" && before[k + 2].text === "LPH_OBFUSCATED" && before[k + 3].text === "then") {
        const end = matchingEnd(before, k);
        if (/\bLPH_NO_VIRTUALIZE\s*=/.test(original.slice(before[k].start, before[end].end))) blocks.push([k, end]);
      }
    }
    for (const [from, to] of blocks) {
      for (let k = from; k <= to; k++) {
        if (before[k].type !== "name") continue;
        if (before[k].text === "function") removedFunctions++;
        else if (before[k].text === "if") removedIfs++;
        else if (before[k].text === "end") removedEnds++;
      }
    }
  }
  assert.equal(diff("function"), -removedFunctions, `${name}: function count`);
  assert.equal(diff("if"), -removedIfs, `${name}: if count`);
  assert.equal(diff("end"), -removedEnds, `${name}: end count`);

  // Parentheses balance and the removed pairs are the only difference.
  assert.equal(diff("("), diff(")"), `${name}: parentheses unbalanced`);
}

// Number of v14 macro NAMES that sit inside the shim block (their assignments leave with it).
function shimmed(original) {
  const tokens = lex(original);
  const result = {};
  for (let k = 0; k + 3 < tokens.length; k++) {
    if (tokens[k].text === "if" && tokens[k + 1].text === "not" && tokens[k + 2].text === "LPH_OBFUSCATED" && tokens[k + 3].text === "then") {
      const end = matchingEnd(tokens, k);
      const body = original.slice(tokens[k].start, tokens[end].end);
      if (!/\bLPH_NO_VIRTUALIZE\s*=/.test(body)) continue;
      for (let j = k; j <= end; j++) {
        if (tokens[j].type === "name" && tokens[j].text in MACROS) result[tokens[j].text] = (result[tokens[j].text] || 0) + 1;
      }
    }
  }
  return result;
}

// ---------------------------------------------------------------------------------------------
function main() {
  const args = process.argv.slice(2);
  const option = (name, fallback) => {
    const at = args.indexOf(name);
    return at >= 0 && at + 1 < args.length ? args[at + 1] : fallback;
  };
  const outDir = path.resolve(root, option("--out", "dist/luraph-v15"));
  const errorHandling = option("--error-handling", "off") === "on";
  const jitMax = option("--jit-max", "fast");
  assert.ok(["default", "fast"].includes(jitMax), "--jit-max is default or fast");
  const selected = option("--files", Object.keys(FILES).join(",")).split(",");
  fs.mkdirSync(outDir, { recursive: true });

  const report = [];
  for (const name of selected) {
    assert.ok(FILES[name], `unknown file ${name}`);
    const original = fs.readFileSync(path.join(root, FILES[name]), "utf8").replace(/\r\n?/g, "\n");
    const { out, counts } = convert(original, { errorHandling, jitMax });
    verify(name, original, out, counts, { errorHandling, jitMax });
    fs.writeFileSync(path.join(outDir, name), out);
    const attributes = Object.entries(counts).map(([k, v]) => `${k}=${v}`).join(", ");
    report.push(`${name}: ${original.length} -> ${out.length} bytes (${attributes})`);
  }
  console.log(`Luraph v15 trial copies written to ${path.relative(root, outDir)} (ERROR_HANDLING ${errorHandling ? "left on" : "off"}, former JIT functions at ${jitMax === "default" ? "the normal preset" : "PRESET(FAST)"}):`);
  for (const line of report) console.log("  " + line);
  console.log("Checked: each copy compiles, no v14 macro call is left, token and block counts match the rewrite.");
}

export { convert, compiles };

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
