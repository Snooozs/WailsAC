"use client";

import { usePathname } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useMemo, useSyncExternalStore } from "react";

import { DomTranslator } from "@/lib/i18n/dom-translator";
import {
  DEFAULT_LANGUAGE,
  LANGUAGE_STORAGE_KEY,
  type LanguageCode,
  type LanguagePreference,
  isTranslatablePath,
  loadDictionary,
  parsePreference,
  resolveLanguage,
} from "@/lib/i18n/languages";

type LanguageContextValue = {
  /** The language the panel is shown in right now. */
  language: LanguageCode;
  /** What the person picked: a language, or "auto" for the browser's. */
  preference: LanguagePreference;
  setPreference: (preference: LanguagePreference) => void;
};

const LanguageContext = createContext<LanguageContextValue>({
  language: DEFAULT_LANGUAGE,
  preference: "auto",
  setPreference: () => {},
});

const PREFERENCE_EVENT = "wails-language-change";

function subscribe(onChange: () => void): () => void {
  window.addEventListener("storage", onChange);
  window.addEventListener("languagechange", onChange);
  window.addEventListener(PREFERENCE_EVENT, onChange);
  return () => {
    window.removeEventListener("storage", onChange);
    window.removeEventListener("languagechange", onChange);
    window.removeEventListener(PREFERENCE_EVENT, onChange);
  };
}

function readPreference(): LanguagePreference {
  try {
    return parsePreference(window.localStorage.getItem(LANGUAGE_STORAGE_KEY));
  } catch {
    return "auto";
  }
}

/** Preference and browser languages as one string, so the store snapshot stays a stable primitive. */
function clientSnapshot(): string {
  const browser = navigator.languages?.length ? navigator.languages : [navigator.language];
  return `${readPreference()}|${browser.join(",")}`;
}

function serverSnapshot(): string {
  return "auto|";
}

let translator: DomTranslator | null = null;

export function LanguageProvider({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const snapshot = useSyncExternalStore(subscribe, clientSnapshot, serverSnapshot);
  const [storedPreference, browserList] = snapshot.split("|");
  const preference = parsePreference(storedPreference);
  const language = useMemo(
    () => resolveLanguage(preference, browserList ? browserList.split(",") : []),
    [preference, browserList],
  );
  const shown: LanguageCode = isTranslatablePath(pathname) ? language : DEFAULT_LANGUAGE;

  useEffect(() => {
    const html = document.documentElement;
    html.dataset.baseLang ??= html.lang || DEFAULT_LANGUAGE;
    if (shown === DEFAULT_LANGUAGE) {
      translator?.setDictionary(null);
      html.lang = html.dataset.baseLang;
      return;
    }
    let cancelled = false;
    loadDictionary(shown)
      .then((dictionary) => {
        if (cancelled || !dictionary) return;
        translator ??= new DomTranslator();
        translator.start(document.body);
        translator.setDictionary(dictionary);
        html.lang = shown;
      })
      .catch(() => {
        // The dictionary could not be loaded: the panel simply stays in English.
      });
    return () => {
      cancelled = true;
    };
  }, [shown]);

  const setPreference = useCallback((next: LanguagePreference) => {
    try {
      if (next === "auto") window.localStorage.removeItem(LANGUAGE_STORAGE_KEY);
      else window.localStorage.setItem(LANGUAGE_STORAGE_KEY, next);
    } catch {
      // Private mode without storage: the choice cannot be kept.
    }
    window.dispatchEvent(new Event(PREFERENCE_EVENT));
  }, []);

  const value = useMemo(() => ({ language, preference, setPreference }), [language, preference, setPreference]);
  return <LanguageContext.Provider value={value}>{children}</LanguageContext.Provider>;
}

export function useLanguage(): LanguageContextValue {
  return useContext(LanguageContext);
}
