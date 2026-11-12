/** Languages the panel can be shown in. English is the wording in the components themselves; every
 * other language is a dictionary in ./dictionaries that maps an English text to its translation. */
export const LANGUAGES = [
  { code: "en", name: "English" },
  { code: "de", name: "Deutsch" },
  { code: "fr", name: "Français" },
  { code: "es", name: "Español" },
  { code: "pt", name: "Português" },
  { code: "it", name: "Italiano" },
  { code: "nl", name: "Nederlands" },
  { code: "pl", name: "Polski" },
  { code: "tr", name: "Türkçe" },
  { code: "ru", name: "Русский" },
] as const;

export type LanguageCode = (typeof LANGUAGES)[number]["code"];
/** What the person chose: one language, or "auto" to follow the browser. */
export type LanguagePreference = LanguageCode | "auto";

export const DEFAULT_LANGUAGE: LanguageCode = "en";
export const LANGUAGE_STORAGE_KEY = "wails-language";

const CODES = new Set<string>(LANGUAGES.map((language) => language.code));

export function isLanguageCode(value: unknown): value is LanguageCode {
  return typeof value === "string" && CODES.has(value);
}

export function parsePreference(value: unknown): LanguagePreference {
  return isLanguageCode(value) ? value : "auto";
}

/** The first browser language the panel has, by its primary subtag ("pt-BR" is "pt"). */
export function detectLanguage(browserLanguages: readonly string[]): LanguageCode {
  for (const tag of browserLanguages) {
    if (typeof tag !== "string") continue;
    const primary = tag.trim().toLowerCase().split(/[-_]/)[0];
    if (isLanguageCode(primary)) return primary;
  }
  return DEFAULT_LANGUAGE;
}

export function resolveLanguage(preference: LanguagePreference, browserLanguages: readonly string[]): LanguageCode {
  return preference === "auto" ? detectLanguage(browserLanguages) : preference;
}

/** Pages the runtime translation leaves alone: the landing page has its own language versions, and
 * legal texts stay in the wording they were written in. */
export function isTranslatablePath(pathname: string): boolean {
  if (pathname === "/" || pathname === "/de" || pathname.startsWith("/de/")) return false;
  if (pathname === "/shop" || pathname.startsWith("/shop/")) return false;
  for (const legal of ["/tos", "/privacy", "/dashboard/tos"]) {
    if (pathname === legal || pathname.startsWith(`${legal}/`)) return false;
  }
  return true;
}

export type Dictionary = Record<string, string>;

const LOADERS: Record<Exclude<LanguageCode, "en">, () => Promise<{ default: Dictionary }>> = {
  de: () => import("./dictionaries/de.json"),
  fr: () => import("./dictionaries/fr.json"),
  es: () => import("./dictionaries/es.json"),
  pt: () => import("./dictionaries/pt.json"),
  it: () => import("./dictionaries/it.json"),
  nl: () => import("./dictionaries/nl.json"),
  pl: () => import("./dictionaries/pl.json"),
  tr: () => import("./dictionaries/tr.json"),
  ru: () => import("./dictionaries/ru.json"),
};

export async function loadDictionary(code: LanguageCode): Promise<Dictionary | null> {
  if (code === "en") return null;
  return (await LOADERS[code]()).default;
}
