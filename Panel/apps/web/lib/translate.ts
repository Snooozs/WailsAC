/** Translation of a short note into English, done by the browser itself (Chromium's on-device
 * LanguageDetector and Translator). The text never leaves the machine and no third-party service is
 * involved; a browser without these APIs simply gets no translate button. */

type Availability = "unavailable" | "downloadable" | "downloading" | "available";

type DetectorInstance = {
  detect(text: string): Promise<Array<{ detectedLanguage: string | null; confidence: number }>>;
  destroy?: () => void;
};
type DetectorApi = {
  availability(): Promise<Availability>;
  create(): Promise<DetectorInstance>;
};

type TranslatorInstance = {
  translate(text: string): Promise<string>;
  destroy?: () => void;
};
type TranslatorApi = {
  availability(options: { sourceLanguage: string; targetLanguage: string }): Promise<Availability>;
  create(options: { sourceLanguage: string; targetLanguage: string }): Promise<TranslatorInstance>;
};

function detectorApi(): DetectorApi | null {
  const api = (globalThis as { LanguageDetector?: DetectorApi }).LanguageDetector;
  return api && typeof api.create === "function" && typeof api.availability === "function" ? api : null;
}

function translatorApi(): TranslatorApi | null {
  const api = (globalThis as { Translator?: TranslatorApi }).Translator;
  return api && typeof api.create === "function" && typeof api.availability === "function" ? api : null;
}

export const NOTE_TARGET_LANGUAGE = "en";
/** Below this the detector is guessing, so the note is treated as "maybe foreign" and the button stays. */
const CONFIDENT = 0.5;

export function translationSupported(): boolean {
  return detectorApi() !== null && translatorApi() !== null;
}

export type NoteLanguage =
  /** No on-device support, or the detector cannot work on this machine. */
  | { kind: "unsupported" }
  /** The detector model is not on this machine yet; it can only be fetched from a click. */
  | { kind: "unknown" }
  | { kind: "english" }
  | { kind: "foreign"; language: string };

function classify(
  guesses: Array<{ detectedLanguage: string | null; confidence: number }>,
): NoteLanguage {
  const best = [...guesses].sort((a, b) => b.confidence - a.confidence)[0];
  if (!best?.detectedLanguage || best.detectedLanguage === "und" || best.confidence < CONFIDENT) {
    return { kind: "unknown" };
  }
  const language = best.detectedLanguage;
  return language.toLowerCase() === NOTE_TARGET_LANGUAGE || language.toLowerCase().startsWith(`${NOTE_TARGET_LANGUAGE}-`)
    ? { kind: "english" }
    : { kind: "foreign", language };
}

/** What language a note is in. Without `download` it only uses a detector that is already on this
 * machine, because fetching the model needs a user click. */
export async function detectNoteLanguage(text: string, download: boolean): Promise<NoteLanguage> {
  const detector = detectorApi();
  if (!detector || !translatorApi()) return { kind: "unsupported" };
  try {
    const availability = await detector.availability();
    if (availability === "unavailable") return { kind: "unsupported" };
    if (availability !== "available" && !download) return { kind: "unknown" };
    const instance = await detector.create();
    try {
      return classify(await instance.detect(text));
    } finally {
      instance.destroy?.();
    }
  } catch {
    return { kind: "unsupported" };
  }
}

export class TranslationUnavailableError extends Error {}

export async function translateNoteToEnglish(text: string, sourceLanguage: string): Promise<string> {
  const translator = translatorApi();
  if (!translator) throw new TranslationUnavailableError("unsupported");
  const options = { sourceLanguage, targetLanguage: NOTE_TARGET_LANGUAGE };
  const availability = await translator.availability(options);
  if (availability === "unavailable") throw new TranslationUnavailableError("language_pair");
  const instance = await translator.create(options);
  try {
    return await instance.translate(text);
  } finally {
    instance.destroy?.();
  }
}
