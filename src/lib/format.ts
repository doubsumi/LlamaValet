/** Human-readable byte size, e.g. `4.36 GB`. */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const exp = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / 1024 ** exp;
  const digits = value >= 100 || exp === 0 ? 0 : value >= 10 ? 1 : 2;
  return `${value.toFixed(digits)} ${units[exp]}`;
}

/** `12,345` grouping. */
export function formatNumber(n: number): string {
  return new Intl.NumberFormat("zh-CN").format(Math.round(n || 0));
}

/** Compact token count: `1.2K`, `3.4M`. */
export function formatTokens(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "0";
  if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(2)}B`;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 10_000) return `${(n / 1_000).toFixed(1)}K`;
  return formatNumber(n);
}

/** Milliseconds → `1.24s` / `12.3s` / `2m 05s`. */
export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "—";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const s = ms / 1000;
  if (s < 60) return `${s.toFixed(s < 10 ? 2 : 1)} s`;
  const m = Math.floor(s / 60);
  const rest = Math.round(s % 60);
  return `${m}m ${String(rest).padStart(2, "0")}s`;
}

/** Runtime clock for the active instance: `00:12`, `01:02:03`. */
export function formatRuntime(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "—";
  const total = Math.floor(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

/** Split a Windows path into `{ dir, name }`. */
export function splitPath(full: string): { dir: string; name: string } {
  const idx = Math.max(full.lastIndexOf("\\"), full.lastIndexOf("/"));
  if (idx < 0) return { dir: "", name: full };
  return { dir: full.slice(0, idx), name: full.slice(idx + 1) };
}

/** True when extra args already place MoE (or dense FFN) weights on the CPU. */
export function hasCpuMoeArg(args: string[]): boolean {
  return args.some((raw) => {
    const a = raw.trim().toLowerCase();
    return (
      a === "-cmoe" ||
      a === "--cpu-moe" ||
      a === "-ncmoe" ||
      a === "--n-cpu-moe" ||
      a.startsWith("--n-cpu-moe=") ||
      a.startsWith("-ncmoe=") ||
      a.startsWith("--cpu-moe=")
    );
  });
}

/** Display value for `n_gpu_layers`: `-1` means llama.cpp auto (flag omitted). */
export function formatNgl(ngl: number): string {
  return ngl < 0 ? "auto" : String(ngl);
}

/** Parse a free-form arguments string into argv tokens (whitespace separated, supports simple quotes). */
export function parseArgs(text: string): string[] {
  const tokens: string[] = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    tokens.push(m[1] ?? m[2] ?? m[3] ?? "");
  }
  return tokens.filter((t) => t.length > 0);
}

/** Speed from /metrics in tokens/second, e.g. `72.5 tok/s`; `—` when idle/unknown. */
export function formatSpeed(tokensPerSecond: number | null | undefined): string {
  if (tokensPerSecond == null || !Number.isFinite(tokensPerSecond) || tokensPerSecond <= 0) return "—";
  return `${tokensPerSecond >= 100 ? tokensPerSecond.toFixed(0) : tokensPerSecond.toFixed(1)} tok/s`;
}

/** Ratio 0..1 → `25.0%`; `—` when unavailable (e.g. build without kv_cache_usage_ratio). */
export function formatRatioPercent(ratio: number | null | undefined, digits = 1): string {
  if (ratio == null || !Number.isFinite(ratio)) return "—";
  return `${(ratio * 100).toFixed(digits)}%`;
}

/** Percent value 0..100 → `37%`; `—` when unavailable. */
export function formatPercentValue(value: number | null | undefined, digits = 0): string {
  if (value == null || !Number.isFinite(value)) return "—";
  return `${value.toFixed(digits)}%`;
}
