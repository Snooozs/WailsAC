import { afterEach, describe, expect, it, vi } from "vitest";

import {
  TranslationUnavailableError,
  detectNoteLanguage,
  translateNoteToEnglish,
  translationSupported,
} from "./translate";

type Scope = { LanguageDetector?: unknown; Translator?: unknown };
const scope = globalThis as Scope;

function installDetector(guesses: Array<{ detectedLanguage: string | null; confidence: number }>, availability = "available") {
  const destroy = vi.fn();
  const create = vi.fn(async () => ({ detect: async () => guesses, destroy }));
  scope.LanguageDetector = { availability: async () => availability, create };
  return { create, destroy };
}

function installTranslator(availability = "available") {
  const destroy = vi.fn();
  const translate = vi.fn(async (text: string) => `en:${text}`);
  const create = vi.fn(async () => ({ translate, destroy }));
  scope.Translator = { availability: async () => availability, create };
  return { create, destroy, translate };
}

describe("translate", () => {
  afterEach(() => {
    delete scope.LanguageDetector;
    delete scope.Translator;
  });

  it("is unsupported without the browser's on-device APIs", async () => {
    expect(translationSupported()).toBe(false);
    expect(await detectNoteLanguage("Hallo", true)).toEqual({ kind: "unsupported" });
    await expect(translateNoteToEnglish("Hallo", "de")).rejects.toBeInstanceOf(TranslationUnavailableError);

    installDetector([{ detectedLanguage: "de", confidence: 0.9 }]);
    expect(translationSupported()).toBe(false);
  });

  it("recognises a foreign note and an English one", async () => {
    installTranslator();
    installDetector([
      { detectedLanguage: "en", confidence: 0.1 },
      { detectedLanguage: "de", confidence: 0.85 },
    ]);
    expect(translationSupported()).toBe(true);
    expect(await detectNoteLanguage("Benutzt ein Menü", false)).toEqual({ kind: "foreign", language: "de" });

    installDetector([{ detectedLanguage: "en", confidence: 0.97 }]);
    expect(await detectNoteLanguage("Uses a menu", false)).toEqual({ kind: "english" });

    installDetector([{ detectedLanguage: "en-GB", confidence: 0.8 }]);
    expect(await detectNoteLanguage("Uses a menu", false)).toEqual({ kind: "english" });
  });

  it("treats a weak or undetermined guess as unknown so the button stays", async () => {
    installTranslator();
    installDetector([{ detectedLanguage: "de", confidence: 0.3 }]);
    expect(await detectNoteLanguage("ok", false)).toEqual({ kind: "unknown" });

    installDetector([{ detectedLanguage: "und", confidence: 0.9 }]);
    expect(await detectNoteLanguage("ok", false)).toEqual({ kind: "unknown" });
  });

  it("only downloads the detector model when a click allows it", async () => {
    installTranslator();
    const { create } = installDetector([{ detectedLanguage: "fr", confidence: 0.9 }], "downloadable");

    expect(await detectNoteLanguage("Il triche", false)).toEqual({ kind: "unknown" });
    expect(create).not.toHaveBeenCalled();

    expect(await detectNoteLanguage("Il triche", true)).toEqual({ kind: "foreign", language: "fr" });
    expect(create).toHaveBeenCalledTimes(1);
  });

  it("gives up quietly when the detector is unavailable or throws", async () => {
    installTranslator();
    installDetector([], "unavailable");
    expect(await detectNoteLanguage("x", true)).toEqual({ kind: "unsupported" });

    scope.LanguageDetector = {
      availability: async () => "available",
      create: async () => {
        throw new Error("boom");
      },
    };
    expect(await detectNoteLanguage("x", true)).toEqual({ kind: "unsupported" });
  });

  it("translates into English and releases the translator", async () => {
    const { create, destroy, translate } = installTranslator();

    await expect(translateNoteToEnglish("Hallo", "de")).resolves.toBe("en:Hallo");
    expect(create).toHaveBeenCalledWith({ sourceLanguage: "de", targetLanguage: "en" });
    expect(translate).toHaveBeenCalledWith("Hallo");
    expect(destroy).toHaveBeenCalledTimes(1);
  });

  it("refuses a language pair the browser cannot translate", async () => {
    const { create } = installTranslator("unavailable");

    await expect(translateNoteToEnglish("Hallo", "xx")).rejects.toBeInstanceOf(TranslationUnavailableError);
    expect(create).not.toHaveBeenCalled();
  });
});
