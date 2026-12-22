/**
 * Records a llama-server bundle that the user explicitly downloaded from the onboarding / settings
 * screens, so the onboarding flow can later detect "archives downloaded but not extracted yet"
 * and offer assisted extraction.
 */
export interface PendingLlamaDownload {
  variant: string;
  label: string;
  fileNames: string[];
  /** Epoch ms when the download completed (used to de-duplicate repeated checks). */
  downloadedAt: number;
  /** True once the user chose "暂不" for the assisted extraction prompt. */
  dismissed?: boolean;
}

const STORAGE_KEY = "llamavalet.llamaDownloadPending";

export function readPendingLlamaDownload(): PendingLlamaDownload | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PendingLlamaDownload> | null;
    if (
      !parsed ||
      typeof parsed.variant !== "string" ||
      !Array.isArray(parsed.fileNames) ||
      parsed.fileNames.length === 0 ||
      !parsed.fileNames.every((n) => typeof n === "string" && n.length > 0) ||
      typeof parsed.downloadedAt !== "number"
    ) {
      return null;
    }
    return {
      variant: parsed.variant,
      label: typeof parsed.label === "string" ? parsed.label : parsed.variant,
      fileNames: parsed.fileNames,
      downloadedAt: parsed.downloadedAt,
      dismissed: parsed.dismissed === true,
    };
  } catch {
    return null;
  }
}

export function savePendingLlamaDownload(record: PendingLlamaDownload): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(record));
  } catch {
    // localStorage unavailable — assisted extraction prompt simply won't appear later.
  }
}

export function clearPendingLlamaDownload(): void {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore
  }
}
