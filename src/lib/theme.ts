export type Theme = "light" | "dark";

const STORAGE_KEY = "llamavalet.theme";

/** Read the persisted theme (defaults to light — the app's original clean look). */
export function readTheme(): Theme {
  try {
    return localStorage.getItem(STORAGE_KEY) === "dark" ? "dark" : "light";
  } catch {
    return "light";
  }
}

/** Apply the theme to `<html>` (CSS overrides in index.css key off `.dark`) and persist it. */
export function applyTheme(theme: Theme) {
  const root = document.documentElement;
  root.classList.toggle("dark", theme === "dark");
  root.style.colorScheme = theme;
  try {
    localStorage.setItem(STORAGE_KEY, theme);
  } catch {
    // localStorage unavailable — keep the in-memory theme only.
  }
}
