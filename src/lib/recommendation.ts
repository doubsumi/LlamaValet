import type { CatalogModel, LlamaReleases, OnboardingStatus } from "./api";

export type PlatformOs = "windows" | "macos" | "linux";

/** Detect the current operating system from the WebView user agent. */
export function detectPlatformOs(): PlatformOs {
  try {
    const ua = `${navigator.userAgent || ""} ${navigator.platform || ""}`.toLowerCase();
    if (ua.includes("mac") || ua.includes("darwin")) return "macos";
    if (ua.includes("linux") || ua.includes("x11")) return "linux";
  } catch {
    // fall through to Windows
  }
  return "windows";
}

/** Per-OS / per-language direct download for llama-server (with fallback page). */
export function llamaDownloadFor(
  releases: LlamaReleases | null | undefined,
  os: PlatformOs,
  lang: "zh" | "en",
): { url: string; fileName: string } | null {
  if (!releases) return null;
  const dl = releases.downloads[os] ?? releases.downloads.windows;
  if (!dl) return null;
  const url = lang === "en" ? dl.download_url_en : dl.download_url_zh;
  if (!url) return null;
  return { url, fileName: dl.file_name_hint };
}

/** Find a catalog entry by its stable key. */
export function findCatalogModel(
  catalog: CatalogModel[],
  key: string | null | undefined,
): CatalogModel | undefined {
  if (!key) return undefined;
  return catalog.find((m) => m.key === key);
}

/** Convert the approximate GB size into bytes for `formatBytes` display. */
export function approxSizeBytes(model: CatalogModel): number {
  return Math.round(model.approx_size_gb * 1024 ** 3);
}

/** Pick the direct download URL for the current interface language:
 *  Chinese → domestic mirror; English → overseas Hugging Face. */
export function downloadUrlFor(model: CatalogModel, lang: "zh" | "en"): string {
  if (lang === "en") return model.download_url_en || model.download_page;
  return model.download_url_zh || model.download_page;
}

/** Default + optional catalog models for an onboarding status. */
export function recommendationModels(status: OnboardingStatus): {
  defaultModel: CatalogModel | undefined;
  optionalModels: CatalogModel[];
} {
  const defaultModel = findCatalogModel(status.model_catalog, status.recommendation.default_model);
  const optionalModels = status.recommendation.optional_models
    .map((key) => findCatalogModel(status.model_catalog, key))
    .filter((m): m is CatalogModel => Boolean(m));
  return { defaultModel, optionalModels };
}
