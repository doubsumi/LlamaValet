/** Custom background image preferences. Stores the image as a data URL in localStorage
 *  so the app never needs network or filesystem access at runtime. */

import { api } from "./api";
import { t } from "./i18n";

const PATH_KEY = "llamavalet.bg.image";
const OPACITY_KEY = "llamavalet.bg.opacity";
const ENABLED_KEY = "llamavalet.bg.enabled";

export interface BackgroundSettings {
  /** data URL of the chosen image, or null when no background is set. */
  image: string | null;
  /** 0..100 opacity of the background layer over the app surface. */
  opacity: number;
  /** Whether the background layer is currently active. */
  enabled: boolean;
}

const DEFAULT: BackgroundSettings = { image: null, opacity: 18, enabled: false };

/** RGB triplets (comma-separated, for `rgba(var(--x), a)`) for the window chrome and the
 *  rounded page-panel frame. Light = white chrome / soft grey page, dark = ink chrome / deep
 *  page. Kept as raw values so the same alpha can be applied to every surface. */
export const CHROME_RGB: Record<"light" | "dark", string> = {
  light: "255, 255, 255",
  dark: "15, 23, 42",
};
export const PANEL_RGB: Record<"light" | "dark", string> = {
  light: "244, 245, 249",
  dark: "11, 17, 32",
};

/**
 * Opacity (0..1) of every window surface — title bar, sidebar and the rounded page panel.
 * Inversely linked to the background strength: the stronger the background image, the more
 * see-through the components become, so adjusting one slider tunes both at once.
 * Floored at 0.15 so text stays legible; no active background keeps surfaces fully opaque.
 */
export function surfaceAlpha(bg: BackgroundSettings): number {
  if (!bg.enabled || !bg.image) return 1;
  const strength = Math.min(100, Math.max(0, bg.opacity)) / 100;
  return Math.max(0.15, 1 - 0.85 * strength);
}

/**
 * Opacity (0..1) of the rounded page panel itself. Unlike the chrome surfaces and
 * cards, this one has no floor: at a full-strength background it reaches 0, so the
 * panel becomes completely transparent and only the background image shows through.
 * No active background keeps the panel fully opaque.
 */
export function panelAlpha(bg: BackgroundSettings): number {
  if (!bg.enabled || !bg.image) return 1;
  const strength = Math.min(100, Math.max(0, bg.opacity)) / 100;
  return 1 - strength;
}

/**
 * Opacity (0..1) of page cards. Floored low so a strong background image shows
 * through; low-contrast helper text inside cards is darkened in the UI to stay
 * readable. No active background keeps cards fully opaque.
 */
export function cardAlpha(bg: BackgroundSettings): number {
  if (!bg.enabled || !bg.image) return 1;
  const strength = Math.min(100, Math.max(0, bg.opacity)) / 100;
  return Math.max(0.1, 1 - 0.85 * strength);
}

/**
 * CSS custom properties applied to the app root, so the title bar, sidebar and the
 * rounded page panel all share one colour system and one adjustable opacity.
 * Light → white chrome / soft grey page; dark → ink chrome / deep page ("黑白双色").
 */
export function surfaceTokens(theme: "light" | "dark", bg: BackgroundSettings): Record<string, string> {
  const light = theme === "light";
  return {
    "--card-rgb": light ? "255, 255, 255" : "16, 26, 46",
    "--chrome-rgb": CHROME_RGB[theme],
    "--chrome-ink-rgb": light ? "15, 23, 42" : "226, 232, 240",
    "--chrome-muted-rgb": light ? "100, 116, 139" : "148, 163, 184",
    "--chrome-accent": light ? "#4f46e5" : "#a5b4fc",
    "--chrome-wash": light ? "rgba(15, 23, 42, 0.05)" : "rgba(255, 255, 255, 0.06)",
    "--chrome-wash-strong": light ? "rgba(15, 23, 42, 0.08)" : "rgba(255, 255, 255, 0.10)",
    "--panel-rgb": PANEL_RGB[theme],
    "--surface-alpha": String(surfaceAlpha(bg)),
    "--panel-alpha": String(panelAlpha(bg)),
    "--card-alpha": String(cardAlpha(bg)),
  };
}

export function readBackground(): BackgroundSettings {
  try {
    const image = localStorage.getItem(PATH_KEY);
    const rawOpacity = Number(localStorage.getItem(OPACITY_KEY));
    const opacity = Number.isFinite(rawOpacity) ? Math.min(100, Math.max(0, rawOpacity)) : DEFAULT.opacity;
    const enabled = localStorage.getItem(ENABLED_KEY) === "1" && Boolean(image);
    return { image: image || null, opacity, enabled };
  } catch {
    return DEFAULT;
  }
}

export function saveBackground(settings: BackgroundSettings): boolean {
  try {
    if (settings.image) localStorage.setItem(PATH_KEY, settings.image);
    else localStorage.removeItem(PATH_KEY);
    localStorage.setItem(OPACITY_KEY, String(settings.opacity));
    localStorage.setItem(ENABLED_KEY, settings.enabled ? "1" : "0");
    return true;
  } catch {
    // localStorage unavailable or quota exceeded (image too large).
    return false;
  }
}

/** Read a local image file (picked via the native dialog) as a data URL via the backend.
 *  Large non-GIF images are downscaled to keep well within the localStorage quota;
 *  GIFs are kept as-is so animation is preserved. */
export function fileToDataUrl(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    api
      .readImageDataUrl(path)
      .then((dataUrl) => {
        if (dataUrl.startsWith("data:image/gif") || dataUrl.length <= 950_000) {
          resolve(dataUrl);
          return;
        }
        const img = new Image();
        img.onload = () => {
          const max = 1600;
          const scale = Math.min(1, max / Math.max(img.width, img.height));
          const canvas = document.createElement("canvas");
          canvas.width = Math.max(1, Math.round(img.width * scale));
          canvas.height = Math.max(1, Math.round(img.height * scale));
          const ctx = canvas.getContext("2d");
          if (!ctx) {
            reject(new Error(t("图片压缩失败")));
            return;
          }
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          resolve(canvas.toDataURL("image/jpeg", 0.82));
        };
        img.onerror = () => reject(new Error(t("图片解码失败")));
        img.src = dataUrl;
      })
      .catch(reject);
  });
}
