import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { EN } from "./locales/en";

export type Lang = "zh" | "en";

const STORAGE_KEY = "llamavalet.lang";
const CHOICE_KEY = "llamavalet.lang.choice";

/**
 * Translation key = the Simplified-Chinese source string.
 *
 * Chinese text in the source code is the key, so a missing English entry can never break the
 * UI (it falls back to Chinese). `t()` is typed against the `EN` dictionary, so an untranslated
 * string becomes a compile error instead of a silent gap.
 */
export type TranslationKey = keyof typeof EN;

export type TParams = Record<string, string | number>;

/** Choose the initial language from the operating system / browser UI locale.
 *  Chinese locales (zh-CN / zh-TW / zh-HK …) → Chinese, everything else → English. */
export function detectSystemLang(): Lang {
  try {
    const list = typeof navigator !== "undefined" ? navigator.languages : undefined;
    const raw = (list && list.length > 0 ? list[0] : typeof navigator !== "undefined" ? navigator.language : "") || "";
    const lower = raw.toLowerCase();
    if (!lower) return "zh";
    return lower.startsWith("zh") ? "zh" : "en";
  } catch {
    return "zh";
  }
}

function readLang(): Lang {
  try {
    // Only an explicit user choice (made in App Settings) overrides the OS locale;
    // legacy auto-saved values without the choice flag fall back to OS detection.
    if (localStorage.getItem(CHOICE_KEY) === "1") {
      const stored = localStorage.getItem(STORAGE_KEY);
      if (stored === "zh" || stored === "en") return stored;
    }
  } catch {
    // localStorage unavailable — fall through to OS detection.
  }
  return detectSystemLang();
}

function interpolate(template: string, params?: TParams): string {
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (whole, name: string) => {
    const value = params[name];
    return value === undefined ? whole : String(value);
  });
}

// Module-level mirror of the provider language so helpers outside React can call `t()`.
let currentLang: Lang = readLang();

/** Translate using the language currently applied (safe to call outside components). */
export function t(key: TranslationKey, params?: TParams): string {
  return interpolate(currentLang === "en" ? EN[key] : key, params);
}

interface I18nValue {
  lang: Lang;
  setLang: (lang: Lang) => void;
  /** Translate using the language rendered by the provider (re-renders on change). */
  t: (key: TranslationKey, params?: TParams) => string;
}

const I18nContext = createContext<I18nValue>({
  lang: "zh",
  setLang: () => {},
  t: (key, params) => interpolate(key, params),
});

export function I18nProvider({ children }: { children: ReactNode }) {
  const [lang, setLangState] = useState<Lang>(() => readLang());

  const setLang = useCallback((next: Lang) => {
    currentLang = next;
    setLangState(next);
    try {
      localStorage.setItem(STORAGE_KEY, next);
      localStorage.setItem(CHOICE_KEY, "1");
    } catch {
      // localStorage unavailable — keep the in-memory language only.
    }
  }, []);

  useEffect(() => {
    currentLang = lang;
    document.documentElement.lang = lang === "en" ? "en" : "zh-CN";
  }, [lang]);

  const value = useMemo<I18nValue>(
    () => ({
      lang,
      setLang,
      t: (key, params) => interpolate(lang === "en" ? EN[key] : key, params),
    }),
    [lang, setLang],
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nValue {
  return useContext(I18nContext);
}
