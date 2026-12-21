import { invoke } from "@tauri-apps/api/core";

// ---------------------------------------------------------------------------
// Types (mirror Rust serde structs in src-tauri/src)
// ---------------------------------------------------------------------------

export interface Config {
  llama_server_path: string;
  model_scan_roots: string[];
  proxy_port: number;
  lan_access_enabled: boolean;
  firewall_rule_name: string;
  default_start_timeout_sec: number;
  default_ctx_size: number;
  default_n_predict: number;
  default_n_gpu_layers: number;
  auto_switch_timeout_sec: number;
  queue_on_switch: boolean;
}

export interface ModelEntry {
  id: string;
  name: string;
  files: string[];
  primary_file: string;
  shard_count: number;
  size_bytes: number;
  quantization: string | null;
  architecture: string | null;
  is_moe: boolean;
  expert_count: number | null;
  ctx_size: number;
  n_predict: number;
  n_gpu_layers: number;
  extra_args: string[];
  supports_embeddings: boolean;
  supports_tools: boolean;
  supports_chat: boolean;
  supports_completion: boolean;
  recommended: boolean;
  display_name: string | null;
  added_at: string;
}

export interface ModelPatch {
  name?: string;
  display_name?: string;
  ctx_size?: number;
  n_predict?: number;
  n_gpu_layers?: number;
  extra_args?: string[];
  supports_embeddings?: boolean;
  supports_tools?: boolean;
  supports_chat?: boolean;
  supports_completion?: boolean;
  recommended?: boolean;
}

export interface AddModelResult {
  already_exists: boolean;
  entry: ModelEntry;
}

export type InstanceState = "starting" | "running" | "stopping" | "failed";

export interface MetricsSnapshot {
  prompt_tokens_total: number;
  generated_tokens_total: number;
  prompt_tokens_seconds: number;
  predicted_tokens_seconds: number;
  kv_cache_usage_ratio: number | null;
  requests_processing: number;
  requests_deferred: number;
  concurrent_slots: [number, number] | null;
  /** Live decode speed derived from /slots while generating; null when idle. */
  live_generation_tps: number | null;
  /** Tokens decoded so far for the in-flight request; null when idle. */
  live_generation_tokens: number | null;
  sampled_at: string;
  raw: string;
}

export interface HardwareStats {
  cpu_usage_percent: number | null;
  memory_used_bytes: number;
  memory_total_bytes: number;
  gpu_available: boolean;
  gpu_name: string | null;
  gpu_utilization_percent: number | null;
  gpu_memory_used_bytes: number | null;
  gpu_memory_total_bytes: number | null;
  gpu_temperature_c: number | null;
  sampled_at: string | null;
}

export interface ActiveInstance {
  model_id: string;
  model_name: string;
  alias: string;
  quantization: string | null;
  pid: number;
  port: number;
  state: InstanceState;
  started_at: string;
  log_file: string;
  ctx_size: number;
  n_predict: number;
  n_gpu_layers: number;
  extra_args: string[];
  error: string | null;
  /** Latest live /metrics + /slots sample (null until the first scrape). */
  snapshot: MetricsSnapshot | null;
}

export interface StartParams {
  alias?: string;
  ctx_size?: number;
  n_predict?: number;
  n_gpu_layers?: number;
  extra_args?: string[];
  timeout_sec?: number;
}

export interface StartFailure {
  code: string;
  message: string;
  log_path: string | null;
  log_tail: string[];
}

export type StartResult =
  | { ok: true; instance: ActiveInstance }
  | { ok: false; error: StartFailure };

export interface ScanProgress {
  scanned_files: number;
  found_ggufs: number;
  current_dir: string;
}

export interface ScanSummary {
  scanned_files: number;
  found_ggufs: number;
  models_added: number;
  models_updated: number;
  total_models: number;
  duration_ms: number;
  roots: string[];
}

export interface GlobalStats {
  total_prompt_tokens: number;
  total_generated_tokens: number;
  total_requests: number;
}

export interface ModelStats {
  prompt_tokens: number;
  generated_tokens: number;
  requests: number;
  last_used_at: string | null;
}

export interface StatsOverview {
  global: GlobalStats;
  per_model: Record<string, ModelStats>;
}

export interface ProxyStatus {
  configured_port: number;
  bound_port: number | null;
  running: boolean;
  error: string | null;
  local_base_url: string;
  agent_config_url: string;
  in_flight: number;
  lan_access_enabled: boolean;
  lan_base_url: string | null;
  lan_agent_config_url: string | null;
}

export interface FirewallRuleInfo {
  exists: boolean;
  enabled: boolean;
  action: string | null;
  local_port: string | null;
  profile: string | null;
  protocol: string | null;
}

export interface LanAccessStatus {
  enabled: boolean;
  lan_ip: string | null;
  lan_base_url: string | null;
  lan_agent_config_url: string | null;
  firewall_rule_name: string;
  firewall_rule: FirewallRuleInfo;
  port_matches: boolean;
  rule_ok: boolean;
  /** True when the elevated helper for this app run is established (no more UAC prompts). */
  elevated_session_active: boolean;
}

// ---------------------------------------------------------------------------
// M7 onboarding (first-run detection + sample GGUF recommendation)
// ---------------------------------------------------------------------------

export interface ServerCheck {
  configured_path: string;
  ok: boolean;
  auto_configured: boolean;
  found_paths: string[];
}

export interface ModelCheck {
  registered: number;
  found_files: number;
  found_dirs: string[];
  auto_registered: number;
}

export interface OnboardingHardwareInfo {
  ram_total_bytes: number;
  ram_available_bytes: number;
  vram_total_bytes: number | null;
  vram_free_bytes: number | null;
  gpu_name: string | null;
  has_dedicated_gpu: boolean;
  cpu_tier: string;
}

export interface CatalogModel {
  key: string;
  display_name: string;
  architecture: string;
  total_params_b: number;
  active_params_b: number;
  quant: string;
  approx_size_gb: number;
  default_context: number;
  download_page: string;
  /** Direct download via domestic mirror (Chinese UI). */
  download_url_zh: string;
  /** Direct download via overseas source (English UI). */
  download_url_en: string;
  file_name_hint: string;
}

export interface RecommendationBottleneck {
  /** `ram` | `ram_vram` */
  kind: "ram" | "ram_vram";
  ram_total_gb: number;
  ram_available_gb: number;
  /** Available RAM needed by the smallest catalog model on the CPU route. */
  ram_required_gb: number;
  vram_total_gb: number | null;
  vram_free_gb: number | null;
  vram_required_gb: number | null;
  /** Smallest catalog model used to derive the requirement (display name). */
  min_model: string;
  /** Chinese summary of the bottleneck (English UI composes its own from the fields). */
  detail: string;
}

export interface ModelRecommendation {
  status: "ok" | "no_model";
  route: "gpu" | "cpu";
  default_model: string | null;
  optional_models: string[];
  downgrade_chain: string[];
  warnings: string[];
  reason: string;
  user_message: string;
  /** Present only for `no_model`: what holds the device back and what to upgrade. */
  bottleneck: RecommendationBottleneck | null;
}

export interface LlamaDownload {
  download_url_zh: string;
  download_url_en: string;
  file_name_hint: string;
}

export interface LlamaDownloads {
  windows: LlamaDownload;
  macos: LlamaDownload;
  linux: LlamaDownload;
}

export interface LlamaReleases {
  release: string;
  releases_page: string;
  downloads: LlamaDownloads;
}

export interface RecommendationConfigInfo {
  version: string;
  updated_at: string;
  model_count: number;
  /** `bundled` | `local` | `github` | `gitee` */
  source: string;
  github_url: string;
  gitee_url: string;
  llama_downloads: LlamaReleases;
}

export interface OnboardingStatus {
  needs_setup: boolean;
  llama_server: ServerCheck;
  models: ModelCheck;
  hardware: OnboardingHardwareInfo;
  recommendation: ModelRecommendation;
  model_catalog: CatalogModel[];
  recommendation_config: RecommendationConfigInfo;
  llama_downloads: LlamaReleases;
  llama_cpp_releases_url: string;
  checked_at: string;
}

export interface DeleteLogsResult {
  deleted: number;
  failed: number;
}

export interface StorageLocations {
  data_dir: string;
  logs_dir: string;
  webview_dir: string;
  install_dir: string;
  exe_path: string;
}

// ---------------------------------------------------------------------------
// Command wrappers (names/params follow design doc §7.3)
// ---------------------------------------------------------------------------

export const api = {
  getConfig: () => invoke<Config>("get_config"),
  setConfig: (config: Config) => invoke<Config>("set_config", { config }),
  getDataDir: () => invoke<string>("get_data_dir"),
  getVramTotalBytes: () => invoke<number | null>("get_vram_total_bytes"),
  getProxyStatus: () => invoke<ProxyStatus>("get_proxy_status"),
  getLanAccessStatus: () => invoke<LanAccessStatus>("get_lan_access_status"),
  setLanAccess: (enabled: boolean) => invoke<Config>("set_lan_access", { enabled }),
  getHardwareStats: () => invoke<HardwareStats>("get_hardware_stats"),

  /** Cached result of the silent startup onboarding check (null until it finishes). */
  getOnboardingStatus: () => invoke<OnboardingStatus | null>("get_onboarding_status"),
  /** Run (or re-run) the onboarding detection now and refresh the cached result. */
  detectOnboarding: () => invoke<OnboardingStatus>("detect_onboarding"),

  /** Metadata about the current model recommendation mapping table. */
  getRecommendationConfigInfo: () => invoke<RecommendationConfigInfo>("get_recommendation_config_info"),
  /** Explicit user action: fetch the latest mapping table from GitHub / Gitee. */
  updateModelRecommendation: (source?: "github" | "gitee") =>
    invoke<RecommendationConfigInfo>("update_model_recommendation", { source: source ?? null }),

  listModels: () => invoke<ModelEntry[]>("list_models"),
  scanModels: (opts: { roots?: string[]; fullDisk?: boolean }) =>
    invoke<ScanSummary>("scan_models", {
      roots: opts.roots ?? null,
      fullDisk: opts.fullDisk ?? false,
    }),
  addModelFile: (path: string) => invoke<AddModelResult>("add_model_file", { path }),
  updateModel: (id: string, patch: ModelPatch) => invoke<ModelEntry>("update_model", { id, patch }),
  deleteModel: (id: string) => invoke<void>("delete_model", { id }),

  findLlamaServer: () => invoke<string[]>("find_llama_server"),
  testLlamaServer: (path: string) => invoke<string>("test_llama_server", { path }),

  /** Start a model; structured startup failures are returned as `{ ok: false, error }` instead of thrown. */
  startModel: async (modelId: string, params: StartParams): Promise<StartResult> => {
    try {
      const instance = await invoke<ActiveInstance>("start_model", { modelId, params });
      return { ok: true, instance };
    } catch (err) {
      if (err && typeof err === "object" && "code" in err && "message" in err) {
        return { ok: false, error: err as StartFailure };
      }
      throw err;
    }
  },
  stopActive: () => invoke<void>("stop_active"),
  getActiveInstance: () => invoke<ActiveInstance | null>("get_active_instance"),
  getActiveLogs: (limit = 200) => invoke<string[]>("get_active_logs", { limit }),

  getStats: () => invoke<StatsOverview>("get_stats"),
  getStatsGlobal: () => invoke<GlobalStats>("get_stats_global"),
  getStatsModel: (name: string) => invoke<ModelStats>("get_stats_model", { name }),
  resetStats: () => invoke<StatsOverview>("reset_stats"),

  openLogsDir: () => invoke<string>("open_logs_dir"),
  /** Delete all past llama-server log files (locked/active files are skipped). */
  deleteLogs: () => invoke<DeleteLogsResult>("delete_logs"),
  /** Directories/files created or occupied by the app (App Settings → Storage). */
  getStorageLocations: () => invoke<StorageLocations>("get_storage_locations"),
  openLogFile: (path: string) => invoke<void>("open_log_file", { path }),
  revealPath: (path: string) => invoke<void>("reveal_path", { path }),
  openExternalUrl: (url: string) => invoke<void>("open_external_url", { url }),
  openLlamaWebui: () => invoke<void>("open_llama_webui"),
  readImageDataUrl: (path: string) => invoke<string>("read_image_data_url", { path }),
};

/** Normalize an unknown thrown value (Tauri rejects with plain strings) into display text. */
export function errText(err: unknown): string {
  if (typeof err === "string") return err;
  if (err instanceof Error) return err.message;
  try {
    return JSON.stringify(err);
  } catch {
    return String(err);
  }
}
