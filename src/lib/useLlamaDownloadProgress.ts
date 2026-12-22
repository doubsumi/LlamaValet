import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";

/** Payload of the `llama-download-progress` Tauri event emitted by `download_llama_bundle`. */
export interface LlamaDownloadProgressEvent {
  variant: string;
  /** `main` (llama.cpp archive) or `dlls` (CUDA runtime DLLs archive). */
  role: string;
  file_name: string;
  index: number;
  total_files: number;
  downloaded: number;
  total: number | null;
  speed_bps: number;
  source: string;
  stage: "probing" | "downloading" | "done" | "error";
}

export interface LlamaFileProgressState {
  role: string;
  fileName: string;
  index: number;
  downloaded: number;
  total: number | null;
  speedBps: number;
  source: string;
  stage: "probing" | "downloading" | "done" | "error";
}

export interface LlamaDownloadProgressState {
  files: LlamaFileProgressState[];
  /** Sum of bytes downloaded across all files in the current bundle. */
  downloaded: number;
  /** Sum of expected sizes when every file has reported its total, otherwise `null`. */
  total: number | null;
  /** Aggregate speed of the files currently transferring, in bytes per second. */
  speedBps: number;
  /** `downloaded / total` in 0..1, or `null` while the total size is unknown. */
  ratio: number | null;
}

const EMPTY: LlamaDownloadProgressState = {
  files: [],
  downloaded: 0,
  total: null,
  speedBps: 0,
  ratio: null,
};

/**
 * Subscribe to live llama-server bundle download progress. Pass `active` = whether a download
 * is currently running in this component; progress is cleared whenever it goes inactive.
 */
export function useLlamaDownloadProgress(active: boolean): LlamaDownloadProgressState {
  const [byRole, setByRole] = useState<Record<string, LlamaFileProgressState>>({});

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void listen<LlamaDownloadProgressEvent>("llama-download-progress", (event) => {
      const e = event.payload;
      const file: LlamaFileProgressState = {
        role: e.role,
        fileName: e.file_name,
        index: e.index,
        downloaded: e.stage === "error" ? 0 : e.downloaded,
        total: e.stage === "error" ? null : e.total,
        speedBps: e.stage === "downloading" ? e.speed_bps : 0,
        source: e.source,
        stage: e.stage,
      };
      setByRole((prev) => {
        // The first file entering the probing stage marks a brand-new download run.
        if (e.stage === "probing" && e.index === 0) return { [e.role]: file };
        return { ...prev, [e.role]: file };
      });
    }).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  useEffect(() => {
    if (!active) setByRole({});
  }, [active]);

  if (!active) return EMPTY;
  const files = Object.values(byRole).sort((a, b) => a.index - b.index);
  if (files.length === 0) return EMPTY;
  const downloaded = files.reduce((sum, f) => sum + f.downloaded, 0);
  const hasAllTotals =
    files.length > 0 && files.every((f) => f.total !== null && f.total > 0);
  const total = hasAllTotals
    ? files.reduce((sum, f) => sum + (f.total ?? 0), 0)
    : null;
  const speedBps = files.reduce((sum, f) => sum + f.speedBps, 0);
  const ratio = total && total > 0 ? Math.min(1, downloaded / total) : null;
  return { files, downloaded, total, speedBps, ratio };
}
