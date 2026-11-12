// Helpers for writing and checking a panel dictionary (lib/i18n/dictionaries/<code>.json).
//
//   node scripts/i18n/dictionary-tools.mjs split <code>   write the English source in chunks of 200 to
//                                                         lib/i18n/dictionaries/.parts/<code>/source-NN.json
//   node scripts/i18n/dictionary-tools.mjs merge <code>   merge .parts/<code>/NN.json (objects English -> translation)
//                                                         into <code>.json, check it, remove the parts
//   node scripts/i18n/dictionary-tools.mjs check [code]   check one dictionary or all of them
//   node scripts/i18n/dictionary-tools.mjs prune          drop entries whose English text is gone
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const WEB_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const I18N_DIR = path.join(WEB_ROOT, "lib", "i18n");
const DICTIONARY_DIR = path.join(I18N_DIR, "dictionaries");
const CHUNK = 200;

function readSource() {
  const source = JSON.parse(fs.readFileSync(path.join(I18N_DIR, "source.json"), "utf8"));
  return [...source.strings, ...source.patterns];
}

function placeholders(text) {
  return (text.match(/\{\d+\}/g) ?? []).sort().join(",");
}

/** Problems of one dictionary; an empty list means it can ship. */
export function dictionaryProblems(dictionary, sourceKeys) {
  const problems = [];
  const known = new Set(sourceKeys);
  if (typeof dictionary !== "object" || dictionary === null || Array.isArray(dictionary)) {
    return ["the dictionary is not a JSON object"];
  }
  for (const [key, value] of Object.entries(dictionary)) {
    if (!known.has(key)) problems.push(`unknown key (not an English UI string): ${JSON.stringify(key)}`);
    if (typeof value !== "string" || value.trim() === "") {
      problems.push(`empty or non-text value for ${JSON.stringify(key)}`);
      continue;
    }
    if (placeholders(key) !== placeholders(value)) problems.push(`placeholders differ for ${JSON.stringify(key)}`);
    if (/<\/?[a-z][^>]*>/i.test(value) && !/<\/?[a-z][^>]*>/i.test(key)) problems.push(`markup in the value for ${JSON.stringify(key)}`);
    if (/[\r\n\t]/.test(value)) problems.push(`line break or tab in the value for ${JSON.stringify(key)}`);
    if (value.length > Math.max(60, key.length * 3)) problems.push(`value is far longer than its source: ${JSON.stringify(key)}`);
  }
  return problems;
}

function partsDir(code) {
  return path.join(DICTIONARY_DIR, ".parts", code);
}

function assertCode(code) {
  if (!/^[a-z]{2}$/.test(code ?? "")) throw new Error("language code has to be two lower-case letters");
}

function split(code) {
  assertCode(code);
  const keys = readSource();
  const directory = partsDir(code);
  fs.mkdirSync(directory, { recursive: true });
  let files = 0;
  for (let start = 0; start < keys.length; start += CHUNK) {
    files += 1;
    const name = `source-${String(files).padStart(2, "0")}.json`;
    fs.writeFileSync(path.join(directory, name), `${JSON.stringify(keys.slice(start, start + CHUNK), null, 1)}\n`);
  }
  console.log(`${keys.length} source texts in ${files} files under ${path.relative(WEB_ROOT, directory)}`);
}

function merge(code) {
  assertCode(code);
  const directory = partsDir(code);
  const parts = fs.readdirSync(directory).filter((name) => /^\d+\.json$/.test(name)).sort();
  if (parts.length === 0) throw new Error(`no NN.json parts in ${directory}`);
  const merged = {};
  for (const name of parts) {
    const part = JSON.parse(fs.readFileSync(path.join(directory, name), "utf8"));
    for (const [key, value] of Object.entries(part)) merged[key] = value;
  }
  const keys = readSource();
  const problems = dictionaryProblems(merged, keys);
  if (problems.length > 0) {
    console.error(problems.slice(0, 40).join("\n"));
    console.error(`${problems.length} problem(s); fix the parts and merge again.`);
    process.exit(1);
  }
  const ordered = {};
  for (const key of keys) if (key in merged) ordered[key] = merged[key];
  fs.writeFileSync(path.join(DICTIONARY_DIR, `${code}.json`), `${JSON.stringify(ordered, null, 1)}\n`);
  fs.rmSync(directory, { recursive: true, force: true });
  const coverage = Math.round((Object.keys(ordered).length / keys.length) * 100);
  console.log(`wrote dictionaries/${code}.json: ${Object.keys(ordered).length} of ${keys.length} texts (${coverage} %)`);
}

/** Drops entries whose English text no longer exists in the components. */
function prune() {
  const known = new Set(readSource());
  for (const file of fs.readdirSync(DICTIONARY_DIR).filter((name) => /^[a-z]{2}\.json$/.test(name))) {
    const full = path.join(DICTIONARY_DIR, file);
    const dictionary = JSON.parse(fs.readFileSync(full, "utf8"));
    const kept = {};
    let dropped = 0;
    for (const [key, value] of Object.entries(dictionary)) {
      if (known.has(key)) kept[key] = value;
      else dropped += 1;
    }
    if (dropped > 0) fs.writeFileSync(full, `${JSON.stringify(kept, null, 1)}\n`);
    console.log(`${file}: dropped ${dropped} entr${dropped === 1 ? "y" : "ies"} without a source text`);
  }
}

function check(code) {
  const keys = readSource();
  const files = code ? [`${code}.json`] : fs.readdirSync(DICTIONARY_DIR).filter((name) => /^[a-z]{2}\.json$/.test(name));
  let failed = false;
  for (const file of files) {
    const dictionary = JSON.parse(fs.readFileSync(path.join(DICTIONARY_DIR, file), "utf8"));
    const problems = dictionaryProblems(dictionary, keys);
    const coverage = Math.round((Object.keys(dictionary).length / keys.length) * 100);
    if (problems.length > 0) {
      failed = true;
      console.error(`${file}: ${problems.length} problem(s)\n${problems.slice(0, 20).join("\n")}`);
    } else {
      console.log(`${file}: ok, ${Object.keys(dictionary).length} of ${keys.length} texts (${coverage} %)`);
    }
  }
  if (failed) process.exit(1);
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  const [command, code] = process.argv.slice(2);
  if (command === "split") split(code);
  else if (command === "merge") merge(code);
  else if (command === "check") check(code);
  else if (command === "prune") prune();
  else {
    console.error("usage: dictionary-tools.mjs split|merge|check <code> | prune");
    process.exit(1);
  }
}
