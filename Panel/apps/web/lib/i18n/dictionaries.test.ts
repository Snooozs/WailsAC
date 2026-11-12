// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { dictionaryProblems } from "../../scripts/i18n/dictionary-tools.mjs";
import { extract } from "../../scripts/i18n/extract-strings.mjs";
import { LANGUAGES } from "./languages";
import source from "./source.json";

const DICTIONARY_DIR = path.join(process.cwd(), "lib", "i18n", "dictionaries");
const sourceKeys = [...source.strings, ...source.patterns];

describe("panel dictionaries", () => {
  it("source.json lists exactly the English texts the components contain", () => {
    // A text that changed in a component no longer matches its dictionary entries. Run
    // `npm run i18n:extract`, then translate what `npm run i18n:check` reports as missing.
    const current = extract();
    expect(current.strings).toEqual(source.strings);
    expect(current.patterns).toEqual(source.patterns);
  });

  it("has one dictionary file per listed language and no stray ones", () => {
    const files = fs.readdirSync(DICTIONARY_DIR).filter((name) => name.endsWith(".json")).sort();
    const expected = LANGUAGES.filter((language) => language.code !== "en").map((language) => `${language.code}.json`).sort();
    expect(files).toEqual(expected);
    expect(fs.existsSync(path.join(DICTIONARY_DIR, ".parts"))).toBe(false);
  });

  for (const language of LANGUAGES) {
    if (language.code === "en") continue;
    it(`${language.code}: every entry belongs to a real text, keeps its placeholders and covers the panel`, () => {
      const dictionary = JSON.parse(fs.readFileSync(path.join(DICTIONARY_DIR, `${language.code}.json`), "utf8"));
      expect(dictionaryProblems(dictionary, sourceKeys)).toEqual([]);
      const coverage = Object.keys(dictionary).length / sourceKeys.length;
      expect(coverage, `${language.code} covers ${Math.round(coverage * 100)} %`).toBeGreaterThan(0.8);
      // the menu entry that switches the language has to be translated in every language
      for (const key of ["Account", "Sign out", "Language", "Automatic"]) {
        expect(typeof dictionary[key], `${language.code}: ${key}`).toBe("string");
      }
    });
  }

  it("keeps protection internals out of every translation, like the English texts", () => {
    // Translators only translate; this catches a translation that adds how something is detected.
    const banned = /heartbeat|herzschlag|tamper|integrit|sha-?256|poly1305|hmac/i;
    for (const language of LANGUAGES) {
      if (language.code === "en") continue;
      const dictionary = JSON.parse(fs.readFileSync(path.join(DICTIONARY_DIR, `${language.code}.json`), "utf8")) as Record<string, string>;
      for (const [key, value] of Object.entries(dictionary)) {
        if (banned.test(value) && !banned.test(key)) {
          throw new Error(`${language.code}: translation of ${JSON.stringify(key)} introduces an internal term`);
        }
      }
    }
  });
});
