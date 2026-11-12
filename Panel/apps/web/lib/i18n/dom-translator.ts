/** Shows the panel in another language without touching its components.
 *
 * The components keep their English wording. This layer watches the rendered page and replaces a text
 * (or a placeholder, title, aria-label, alt) whose English wording is a key of the dictionary. A text
 * that is not in the dictionary is left exactly as it is, which is what keeps data out of it: player
 * names, console lines and ban reasons are not UI strings and never match.
 *
 * It only ever assigns `nodeValue` / an attribute of nodes React created. It never inserts, wraps or
 * removes a node, so React's own bookkeeping stays valid (that is what breaks pages under browser
 * translate extensions). When React later writes a new text into a node, the observer sees it and
 * translates that. */
import type { Dictionary } from "./languages";

type Pattern = { regex: RegExp; order: number[]; template: string; weight: number; short: boolean };
export type CompiledDictionary = { exact: Map<string, string>; patterns: Pattern[] };
type Applied = { source: string; applied: string };

const PLACEHOLDER = /\{(\d+)\}/g;
const ATTRIBUTES = ["placeholder", "title", "aria-label", "alt"] as const;
const SKIP_SELECTOR =
  'script,style,noscript,textarea,code,pre,kbd,samp,[translate="no"],.notranslate,[contenteditable="true"]';
/** Where a one-word pattern such as "Kick {0}" may apply: controls and headings, never running text. */
const CHROME_SELECTOR =
  'button,a,label,h1,h2,h3,h4,h5,h6,th,legend,summary,[role="menuitem"],[role="tab"],[role="option"],[role="dialog"] header,[data-sonner-toast]';
const MAX_TEXT = 600;
const MAX_MISSES = 4000;

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function compileDictionary(dictionary: Dictionary): CompiledDictionary {
  const exact = new Map<string, string>();
  const patterns: Pattern[] = [];
  for (const [key, value] of Object.entries(dictionary)) {
    if (typeof value !== "string" || value === "") continue;
    if (!/\{\d+\}/.test(key)) {
      exact.set(key, value);
      continue;
    }
    const order: number[] = [];
    let source = "^";
    for (const part of key.split(/(\{\d+\})/)) {
      const placeholder = /^\{(\d+)\}$/.exec(part);
      if (placeholder) {
        order.push(Number(placeholder[1]));
        source += "([\\s\\S]+?)";
      } else {
        source += escapeRegExp(part);
      }
    }
    const literal = key.replace(PLACEHOLDER, " ").trim();
    patterns.push({
      regex: new RegExp(`${source}$`),
      order,
      template: value,
      weight: literal.length,
      short: literal.split(/\s+/).filter((word) => /[A-Za-z]{2}/.test(word)).length < 2,
    });
  }
  patterns.sort((a, b) => b.weight - a.weight);
  return { exact, patterns };
}

/** The translation of one rendered text, or null when it is not a UI string of this dictionary. */
export function translateText(
  compiled: CompiledDictionary,
  text: string,
  allowShortPatterns: boolean,
  misses?: Set<string>,
): string | null {
  if (text.length < 2 || text.length > MAX_TEXT) return null;
  const parts = /^(\s*)([\s\S]*?)(\s*)$/.exec(text);
  if (!parts) return null;
  const core = parts[2].replace(/\s+/g, " ");
  if (core.length < 2 || !/[A-Za-z]{2}/.test(core)) return null;
  const exact = compiled.exact.get(core);
  if (exact !== undefined) return parts[1] + exact + parts[3];
  const missKey = allowShortPatterns ? `1${core}` : `0${core}`;
  if (misses?.has(missKey)) return null;
  for (const pattern of compiled.patterns) {
    if (pattern.short && !allowShortPatterns) continue;
    const match = pattern.regex.exec(core);
    if (!match) continue;
    const values = new Map<number, string>();
    pattern.order.forEach((index, position) => {
      const value = match[position + 1];
      values.set(index, compiled.exact.get(value) ?? value);
    });
    const filled = pattern.template.replace(PLACEHOLDER, (whole, index: string) => values.get(Number(index)) ?? whole);
    return parts[1] + filled + parts[3];
  }
  if (misses) {
    if (misses.size >= MAX_MISSES) misses.clear();
    misses.add(missKey);
  }
  return null;
}

export class DomTranslator {
  private compiled: CompiledDictionary | null = null;
  private observer: MutationObserver | null = null;
  private root: HTMLElement | null = null;
  private readonly texts = new WeakMap<Text, Applied>();
  private readonly attributes = new WeakMap<Element, Map<string, Applied>>();
  private readonly misses = new Set<string>();

  /** Begins watching `root`. Calling it again with the same root does nothing. */
  start(root: HTMLElement): void {
    if (this.root === root && this.observer) return;
    this.stop();
    this.root = root;
    this.observer = new MutationObserver((records) => this.handle(records));
    this.observer.observe(root, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: [...ATTRIBUTES],
    });
  }

  /** Switches the language. `null` puts every translated text back to its English wording. */
  setDictionary(dictionary: Dictionary | null): void {
    this.compiled = dictionary ? compileDictionary(dictionary) : null;
    this.misses.clear();
    if (this.root) {
      this.processTree(this.root);
      this.observer?.takeRecords();
    }
  }

  stop(): void {
    if (this.root) {
      this.compiled = null;
      this.processTree(this.root);
    }
    this.observer?.disconnect();
    this.observer = null;
    this.root = null;
  }

  /** Applies pending changes now instead of at the next microtask. For tests. */
  flush(): void {
    if (this.observer) this.handle(this.observer.takeRecords());
  }

  private handle(records: MutationRecord[]): void {
    for (const record of records) {
      if (record.type === "characterData") {
        if (record.target.nodeType === Node.TEXT_NODE) this.processText(record.target as Text);
      } else if (record.type === "attributes") {
        if (record.attributeName && record.target.nodeType === Node.ELEMENT_NODE) {
          const element = record.target as Element;
          if (!element.closest(SKIP_SELECTOR)) this.processAttribute(element, record.attributeName);
        }
      } else {
        record.addedNodes.forEach((node) => this.processTree(node));
      }
    }
    // The writes above produced records of their own; they are already in their final state.
    this.observer?.takeRecords();
  }

  private processTree(node: Node): void {
    if (node.nodeType === Node.TEXT_NODE) {
      this.processText(node as Text);
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const element = node as Element;
    if (element.closest(SKIP_SELECTOR)) return;
    this.processElement(element);
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode: (candidate) =>
        candidate.nodeType === Node.ELEMENT_NODE && (candidate as Element).matches(SKIP_SELECTOR)
          ? NodeFilter.FILTER_REJECT
          : NodeFilter.FILTER_ACCEPT,
    });
    for (let current = walker.nextNode(); current; current = walker.nextNode()) {
      if (current.nodeType === Node.TEXT_NODE) this.applyText(current as Text);
      else this.processElement(current as Element);
    }
  }

  private processElement(element: Element): void {
    for (const name of ATTRIBUTES) {
      if (element.hasAttribute(name) || this.attributes.get(element)?.has(name)) this.processAttribute(element, name);
    }
  }

  private processText(node: Text): void {
    const parent = node.parentElement;
    if (!parent || parent.closest(SKIP_SELECTOR)) return;
    this.applyText(node);
  }

  private applyText(node: Text): void {
    const current = node.nodeValue ?? "";
    const record = this.texts.get(node);
    const source = record && record.applied === current ? record.source : current;
    let translated: string | null = null;
    if (this.compiled) {
      const chrome = node.parentElement?.closest(CHROME_SELECTOR) != null;
      translated = translateText(this.compiled, source, chrome, this.misses);
    }
    const next = translated ?? source;
    if (next !== current) node.nodeValue = next;
    if (translated === null) this.texts.delete(node);
    else this.texts.set(node, { source, applied: next });
  }

  private processAttribute(element: Element, name: string): void {
    const current = element.getAttribute(name);
    const records = this.attributes.get(element);
    const record = records?.get(name);
    if (current === null) {
      records?.delete(name);
      return;
    }
    const source = record && record.applied === current ? record.source : current;
    const translated = this.compiled ? translateText(this.compiled, source, true, this.misses) : null;
    const next = translated ?? source;
    if (next !== current) element.setAttribute(name, next);
    if (translated === null) {
      records?.delete(name);
    } else if (records) {
      records.set(name, { source, applied: next });
    } else {
      this.attributes.set(element, new Map([[name, { source, applied: next }]]));
    }
  }
}
