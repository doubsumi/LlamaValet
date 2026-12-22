import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { api, type DownloadJobSnapshot } from "./api";

/** Active statuses: probing / downloading / paused. */
export function isActiveDownloadJob(job: DownloadJobSnapshot): boolean {
  return job.status === "probing" || job.status === "downloading" || job.status === "paused";
}

/** Latest snapshot of every download job created in this session (live via events). */
export function useDownloadJobs(): DownloadJobSnapshot[] {
  const [jobs, setJobs] = useState<Record<string, DownloadJobSnapshot>>({});

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    const apply = (snap: DownloadJobSnapshot) => {
      setJobs((prev) => {
        const cur = prev[snap.id];
        if (cur && cur.updated_at > snap.updated_at) return prev;
        return { ...prev, [snap.id]: snap };
      });
    };
    void api
      .listDownloadJobs()
      .then((list) => {
        if (disposed) return;
        for (const snap of list) apply(snap);
      })
      .catch(() => {
        // No jobs yet / backend unavailable — live events still populate the list.
      });
    void listen<DownloadJobSnapshot>("download-job-updated", (event) => {
      if (!disposed) apply(event.payload);
    }).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  return Object.values(jobs).sort((a, b) => a.created_at - b.created_at || a.index - b.index);
}

/**
 * Jobs of the most recent group matching `predicate` (e.g. the current llama / GGUF download
 * run), ordered main/model first. Earlier completed groups of the same kind are ignored.
 */
export function latestGroup(
  jobs: DownloadJobSnapshot[],
  predicate: (job: DownloadJobSnapshot) => boolean,
): DownloadJobSnapshot[] {
  const filtered = jobs.filter(predicate);
  if (filtered.length === 0) return [];
  let best = filtered[0];
  for (const job of filtered) {
    if (job.created_at >= best.created_at) best = job;
  }
  return filtered
    .filter((job) => job.group_id === best.group_id)
    .sort((a, b) => a.index - b.index);
}
