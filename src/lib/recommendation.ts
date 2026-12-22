import type { CatalogModel, LlamaReleases, LlamaVariantFile, OnboardingStatus } from "./api";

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

export interface LlamaBundleFileChoice {
  /** `main` = llama.cpp archive with llama-server.exe; `dlls` = CUDA runtime DLLs archive. */
  role: "main" | "dlls";
  url: string;
  fileName: string;
}

export interface LlamaDownloadChoice {
  /** Variant key (cuda13 | cuda12 | vulkan | cpu) or `default` for legacy flat links. */
  variant: string;
  /** Display label from the config, e.g. `CUDA 13.5`, `Vulkan`, `CPU` (empty for legacy links). */
  label: string;
  files: LlamaBundleFileChoice[];
  /** True when a separate CUDA runtime DLLs archive must be downloaded and extracted alongside. */
  hasDlls: boolean;
  /** Legacy single-link config without per-backend variants (browser fallback). */
  legacy: boolean;
}

/** Pick the llama-server download bundle for the current OS / language / recommended GPU variant. */
export function llamaBundleFor(
  releases: LlamaReleases | null | undefined,
  os: PlatformOs,
  lang: "zh" | "en",
  preferredVariant?: string | null,
): LlamaDownloadChoice | null {
  if (!releases) return null;
  const dl = releases.downloads[os] ?? releases.downloads.windows;
  if (!dl) return null;
  const variants = dl.variants;
  const keys = variants ? Object.keys(variants) : [];
  if (os === "windows" && variants && keys.length > 0) {
    const pickKey =
      preferredVariant && variants[preferredVariant]
        ? preferredVariant
        : variants.cpu
          ? "cpu"
          : keys[0];
    const variant = variants[pickKey];
    const pickFile = (file: LlamaVariantFile): { url: string; fileName: string } => ({
      url: lang === "en" ? file.download_url_en : file.download_url_zh,
      fileName: file.file_name_hint,
    });
    const main = pickFile(variant.main);
    if (!main.url) return null;
    const files: LlamaBundleFileChoice[] = [{ role: "main", ...main }];
    if (variant.dlls) {
      const dlls = pickFile(variant.dlls);
      if (dlls.url) files.push({ role: "dlls", ...dlls });
    }
    return {
      variant: pickKey,
      label: variant.label || pickKey,
      files,
      hasDlls: Boolean(variant.dlls),
      legacy: false,
    };
  }
  const url = lang === "en" ? dl.download_url_en : dl.download_url_zh;
  if (!url) return null;
  return {
    variant: "default",
    label: "",
    files: [{ role: "main", url, fileName: dl.file_name_hint }],
    hasDlls: false,
    legacy: true,
  };
}

/** Short badge label for a detected llama-server backend. */
export function backendShortLabel(backend: string | null | undefined): string {
  switch ((backend ?? "").toLowerCase()) {
    case "cuda":
      return "CUDA";
    case "vulkan":
      return "Vulkan";
    case "cpu":
      return "CPU";
    default:
      return "";
  }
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
