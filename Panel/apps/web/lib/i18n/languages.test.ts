import { describe, expect, it } from "vitest";

import {
  LANGUAGES,
  detectLanguage,
  isLanguageCode,
  isTranslatablePath,
  loadDictionary,
  parsePreference,
  resolveLanguage,
} from "./languages";

describe("language choice", () => {
  it("follows the first browser language the panel has", () => {
    expect(detectLanguage(["de-DE", "de", "en-US"])).toBe("de");
    expect(detectLanguage(["pt-BR"])).toBe("pt");
    expect(detectLanguage(["sv-SE", "fr-CA", "en"])).toBe("fr");
    expect(detectLanguage(["RU"])).toBe("ru");
    expect(detectLanguage(["tr_TR"])).toBe("tr");
  });

  it("falls back to English for a language it has no dictionary for, or for nothing at all", () => {
    expect(detectLanguage(["ja-JP", "ko"])).toBe("en");
    expect(detectLanguage([])).toBe("en");
    expect(detectLanguage(["", " ", undefined as unknown as string])).toBe("en");
  });

  it("does not skip ahead of English when English comes first", () => {
    expect(detectLanguage(["en-GB", "de"])).toBe("en");
  });

  it("lets an explicit choice win over the browser", () => {
    expect(resolveLanguage("fr", ["de-DE"])).toBe("fr");
    expect(resolveLanguage("en", ["de-DE"])).toBe("en");
    expect(resolveLanguage("auto", ["de-DE"])).toBe("de");
  });

  it("treats anything stored that is not a known language as automatic", () => {
    expect(parsePreference("de")).toBe("de");
    expect(parsePreference("auto")).toBe("auto");
    expect(parsePreference(null)).toBe("auto");
    expect(parsePreference("xx")).toBe("auto");
    expect(parsePreference("<script>")).toBe("auto");
    expect(isLanguageCode("constructor")).toBe(false);
    expect(isLanguageCode("__proto__")).toBe(false);
  });

  it("leaves the landing page and the legal texts alone", () => {
    for (const path of ["/", "/de", "/shop", "/tos", "/privacy", "/dashboard/tos"]) {
      expect(isTranslatablePath(path), path).toBe(false);
    }
    for (const path of ["/dashboard", "/dashboard/server/abc/bans", "/login", "/docs", "/register", "/design", "/dashboard/tosser"]) {
      expect(isTranslatablePath(path), path).toBe(true);
    }
  });

  it("has a dictionary for every listed language except English", async () => {
    expect(await loadDictionary("en")).toBeNull();
    for (const language of LANGUAGES) {
      if (language.code === "en") continue;
      const dictionary = await loadDictionary(language.code);
      expect(dictionary, language.code).not.toBeNull();
      expect(Object.keys(dictionary!).length, language.code).toBeGreaterThan(500);
    }
  });
});
