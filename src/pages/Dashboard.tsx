import { useEffect, useRef, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { listen } from "@tauri-apps/api/event";
import {
  Activity,
  ArrowRight,
  Boxes,
  ChevronDown,
  Cpu,
  FileStack,
  FolderOpen,
  Gauge,
  Loader2,
  MemoryStick,
  MessageSquareText,
  Network,
  Square,
  Sparkles,
  Terminal,
  TrendingUp,
  Wifi,
  WifiOff,
  Zap,
} from "lucide-react";
import type { PageKey } from "../components/Sidebar";
import { AgentPromptRow } from "../components/AgentPromptRow";
import { CopyAddressRow } from "../components/CopyAddressRow";
import { LanAccessConfirmModal, LanWarningBanner, useLanAccess } from "../components/LanAccess";
import { QuickStartMenu } from "../components/QuickStartMenu";
import { RuntimeEnvMenu } from "../components/RuntimeEnvMenu";
import { Badge, Button, Card, Dot, cx } from "../components/ui";
import { PageHeader } from "../components/PageHeader";
import { LogModal } from "../components/LogModal";
import { useToast } from "../components/toast";
import { api, errText, type ActiveInstance, type HardwareStats, type ModelEntry } from "../lib/api";
import { usePageLive } from "../lib/usePageLive";
import { CopyErrorButton } from "../components/CopyErrorButton";
import {
  formatBytes,
  formatNumber,
  formatPercentValue,
  formatRatioPercent,
  formatRuntime,
  formatSpeed,
  formatTokens,
} from "../lib/format";
import { useI18n } from "../lib/i18n";

const STATE_META: Record<ActiveInstance["state"], { label: string; tone: "emerald" | "amber" | "rose" | "slate" }> = {
  starting: { label: "Starting", tone: "amber" },
  running: { label: "Running", tone: "emerald" },
  stopping: { label: "Stopping", tone: "amber" },
  failed: { label: "Failed", tone: "rose" },
};

// Compact button styles used inside the dark hero card.
const heroPrimaryBtn =
  "inline-flex h-8 items-center gap-1.5 rounded-lg bg-white px-3 text-[12.5px] font-medium shadow-md shadow-slate-950/30 transition active:scale-[0.98] disabled:opacity-60";
const heroGhostBtn =
  "inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/15 bg-white/[0.06] px-3 text-[12.5px] font-medium text-neutral-100 backdrop-blur transition hover:bg-white/[0.12] active:scale-[0.98]";
const heroTextBtn =
  "inline-flex h-8 items-center gap-1.5 rounded-lg px-2 text-[12.5px] font-medium text-neutral-200 transition hover:bg-white/[0.08] hover:text-white active:scale-[0.98]";
// LAN access enabled state: separate class list so Tailwind does not merge conflicting
// bg-*/text-* utilities with `heroGhostBtn`.
const heroLanOnBtn =
  "inline-flex h-8 items-center gap-1.5 rounded-lg border border-emerald-300/40 bg-emerald-400/15 px-3 text-[12.5px] font-medium text-emerald-50 backdrop-blur transition hover:bg-emerald-400/25 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-60";

export function Dashboard({ onNavigate, isActive }: { onNavigate: (page: PageKey) => void; isActive: boolean }) {
  const { t } = useI18n();
  const toast = useToast();
  const queryClient = useQueryClient();
  // Polling only runs while Dashboard is the active page and the window is visible & focused.
  const live = usePageLive(isActive);
  const statsQuery = useQuery({
    queryKey: ["stats"],
    queryFn: api.getStats,
    enabled: isActive,
    refetchInterval: live ? 3000 : false,
  });
  const configQuery = useQuery({ queryKey: ["config"], queryFn: api.getConfig, enabled: isActive });
  const modelsQuery = useQuery({ queryKey: ["models"], queryFn: api.listModels, enabled: isActive });
  const activeQuery = useQuery({
    queryKey: ["active"],
    queryFn: api.getActiveInstance,
    enabled: isActive,
    refetchInterval: live ? 1500 : false,
  });
  const proxyQuery = useQuery({
    queryKey: ["proxyStatus"],
    queryFn: api.getProxyStatus,
    enabled: isActive,
    refetchInterval: live ? 2000 : false,
  });
  const hardwareQuery = useQuery({
    queryKey: ["hardware"],
    queryFn: api.getHardwareStats,
    enabled: isActive,
    refetchInterval: live ? 2000 : false,
  });
  const lan = useLanAccess(isActive);

  // Backend state transitions are pushed via Tauri events, so the UI reacts immediately
  // instead of waiting for the next poll.
  useEffect(() => {
    const unlisten = listen("instance-changed", () => {
      void queryClient.invalidateQueries({ queryKey: ["active"] });
    });
    return () => {
      void unlisten.then((fn) => fn());
    };
  }, [queryClient]);

  const models = modelsQuery.data ?? [];
  const global = statsQuery.data?.global;
  const totalSize = models.reduce((sum, m) => sum + m.size_bytes, 0);
  const active = activeQuery.data ?? null;
  const proxy = proxyQuery.data ?? null;
  const hardware = hardwareQuery.data ?? null;
  const snapshot = active?.snapshot ?? null;
  // Prefer the live /slots decode speed while a request is generating; fall back to the
  // last completed request's speed from /metrics.
  const genSpeed =
    snapshot?.live_generation_tps ??
    (snapshot && snapshot.generated_tokens_total > 0 ? snapshot.predicted_tokens_seconds : null);

  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!live || !active || active.state !== "running") return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [live, active]);

  // ---- Quick start dropdown (pick a model → start with registered default params) ----
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuAnchor, setMenuAnchor] = useState<HTMLElement | null>(null);
  const [startingModelId, setStartingModelId] = useState<string | null>(null);
  const quickTriggerRef = useRef<HTMLButtonElement>(null);

  const toggleQuickMenu = () => {
    if (startingModelId) return;
    if (menuOpen) {
      setMenuOpen(false);
      return;
    }
    const el = quickTriggerRef.current;
    if (!el) return;
    setMenuAnchor(el);
    void queryClient.invalidateQueries({ queryKey: ["models"] });
    setMenuOpen(true);
  };
  const closeQuickMenu = () => setMenuOpen(false);

  // Close the dropdown whenever the instance state/model changes (the trigger may be re-rendered).
  useEffect(() => {
    setMenuOpen(false);
  }, [active?.state, active?.model_id]);

  const handleQuickStart = async (model: ModelEntry) => {
    if (startingModelId) return;
    setMenuOpen(false);
    setStartingModelId(model.id);
    try {
      const result = await api.startModel(model.id, {});
      if (result.ok) {
        toast("success", t("已启动「{name}」，llama-server 监听 127.0.0.1:{port}", { name: model.name, port: result.instance.port }));
      } else {
        toast("error", t("启动失败：{message}", { message: result.error.message }));
      }
      await queryClient.invalidateQueries({ queryKey: ["active"] });
    } catch (err) {
      toast("error", t("启动失败：{errText}", { errText: errText(err) }));
      await queryClient.invalidateQueries({ queryKey: ["active"] });
    } finally {
      setStartingModelId(null);
    }
  };

  const requestSwitchModel = (model: ModelEntry) => {
    if (startingModelId) return;
    if (active?.state === "running" && active.model_id === model.id) {
      toast("info", t("「{name}」已经是当前活跃模型", { name: model.name }));
      return;
    }
    setSwitchTarget(model);
  };

  const confirmSwitchModel = async () => {
    const model = switchTarget;
    if (!model || startingModelId) return;
    await handleQuickStart(model);
    setSwitchTarget(null);
  };

  const [logOpen, setLogOpen] = useState(false);
  const [switchTarget, setSwitchTarget] = useState<ModelEntry | null>(null);
  const [stopping, setStopping] = useState(false);
  const handleStop = async () => {
    setStopping(true);
    try {
      await api.stopActive();
      toast("success", t("已停止 llama-server"));
      await queryClient.invalidateQueries({ queryKey: ["active"] });
    } catch (err) {
      toast("error", errText(err));
    } finally {
      setStopping(false);
    }
  };

  const handleOpenLog = async () => {
    if (!active?.log_file) return;
    try {
      await api.revealPath(active.log_file);
    } catch (err) {
      toast("error", errText(err));
    }
  };

  const startedMs = active ? Date.parse(active.started_at) : Number.NaN;
  const runtime = active && active.state === "running" && Number.isFinite(startedMs) ? formatRuntime(now - startedMs) : "—";

  return (
    <div>
      <PageHeader
        title={t("Dashboard")}
        description={t("本机模型与推理服务的控制中心。启动模型后，可在这里查看活跃实例、实时速度与硬件占用。")}
        actions={
          <RuntimeEnvMenu
            config={configQuery.data ?? null}
            proxyRunning={proxy?.running ?? false}
            proxyPort={proxy?.bound_port ?? configQuery.data?.proxy_port ?? 18080}
            onOpenSettings={() => onNavigate("settings")}
          />
        }
      />

      <LanWarningBanner
        enabled={lan.enabled}
        pending={lan.pending}
        lanBaseUrl={lan.status?.lan_base_url ?? proxy?.lan_base_url ?? null}
        onDisable={lan.disable}
        className="mb-5"
      />

      {/* Row 1: active instance + global stats + hardware */}
      <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
        <div className="hero-active-card relative flex flex-col overflow-hidden rounded-2xl bg-gradient-to-br from-black via-neutral-900 to-neutral-600 p-6 text-white shadow-lg shadow-black/25 xl:col-span-5">
          <div className="hero-blob-a pointer-events-none absolute -right-24 -top-28 h-72 w-72 rounded-full bg-white/10 blur-3xl" />
          <div className="hero-blob-b pointer-events-none absolute -bottom-32 -right-10 h-64 w-64 rounded-full bg-white/[0.06] blur-3xl" />

          <div className="relative flex items-center justify-between gap-2.5">
            <div className="flex items-center gap-2.5">
              <span className="text-[11px] font-semibold uppercase tracking-[0.14em] text-neutral-300/80">
                {t("当前活跃模型")}</span>
              {active ? (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-white/10 px-2.5 py-0.5 text-[11px] font-medium text-slate-100 ring-1 ring-inset ring-white/10">
                  <Dot tone={STATE_META[active.state].tone} pulse={active.state === "running" || active.state === "starting"} />
                  {STATE_META[active.state].label}
                </span>
              ) : (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-white/10 px-2.5 py-0.5 text-[11px] font-medium text-slate-200 ring-1 ring-inset ring-white/10">
                  <Dot tone="slate" />
                  Idle
                </span>
              )}
            </div>
            {active && active.state !== "failed" && (
              <button
                ref={quickTriggerRef}
                type="button"
                onClick={toggleQuickMenu}
                disabled={startingModelId !== null || active.state === "stopping"}
                aria-haspopup="menu"
                aria-expanded={menuOpen}
                data-tooltip={t("下拉列出全部模型，选中后使用默认参数立即启动并替换当前实例")}
                className={cx(
                  heroTextBtn,
                  "-mr-1 h-7 px-2 disabled:cursor-not-allowed disabled:opacity-60",
                )}
              >
                {startingModelId !== null ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <MessageSquareText className="h-3.5 w-3.5" />
                )}
                {startingModelId !== null ? t("正在启动…") : t("切换模型")}
                {startingModelId === null && (
                  <ChevronDown className={cx("h-3 w-3 transition-transform", menuOpen && "rotate-180")} />
                )}
              </button>
            )}
          </div>

          {active ? (
            <>
              <div className="relative mt-2.5 flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
                <h2 className="break-all text-[21px] font-semibold leading-snug tracking-tight text-white/95">
                  {active.model_name}
                </h2>
                {active.quantization && (
                  <span className="rounded-full bg-white/10 px-2 py-0.5 text-[11px] font-medium text-neutral-100 ring-1 ring-inset ring-white/10">
                    {active.quantization}
                  </span>
                )}
              </div>
              {active.state === "failed" ? (
                <div className="relative mt-2 flex flex-wrap items-center gap-2">
                  <p className="break-words text-[12.5px] leading-5 text-rose-200">
                    {active.error ?? t("llama-server 启动失败")}
                  </p>
                  <CopyErrorButton
                    title={t("llama-server 启动失败")}
                    message={active.error ?? t("llama-server 启动失败")}
                    extra={{ 模型: active.model_name, 端口: active.port }}
                  />
                </div>
              ) : (
                <p className="relative mt-1.5 text-[12.5px] leading-5 text-neutral-200/75">
                  {t("推理服务位于")}{" "}<span className="font-mono text-neutral-100">http://127.0.0.1:{active.port}</span>
                  <span className="mx-1.5 text-neutral-400/40">·</span>
                  ctx <span className="font-mono tabular-nums text-neutral-100">{active.ctx_size}</span>
                  <span className="mx-1.5 text-neutral-400/40">·</span>
                  ngl <span className="font-mono tabular-nums text-neutral-100">{active.n_gpu_layers < 0 ? "auto" : active.n_gpu_layers}</span>
                  <span className="mx-1.5 text-neutral-400/40">·</span>
                  PID <span className="font-mono tabular-nums text-neutral-100">{active.pid}</span>
                  {active.alias && active.alias !== active.model_name && (
                    <>
                      <span className="mx-1.5 text-neutral-400/40">·</span>
                      alias <span className="font-mono text-neutral-100">{active.alias}</span>
                    </>
                  )}
                </p>
              )}
            </>
          ) : (
            <>
              <h2 className="relative mt-2.5 text-[21px] font-semibold tracking-tight text-white/95">{t("暂无活跃实例")}</h2>
              <p className="relative mt-1.5 text-[12.5px] leading-5 text-neutral-200/70">
                {t("选择一个已登记的 GGUF 模型启动推理服务。启动后这里会实时显示模型状态、运行时长、 生成速度与 KV Cache 占用。")}</p>
            </>
          )}

          {/* Mini KPIs */}
          <div className="relative mt-5 grid grid-cols-3 gap-2.5">
            <HeroStat icon={<Cpu className="h-3.5 w-3.5" />} label={t("上下文")} value={active ? formatNumber(active.ctx_size) : "—"} />
            <HeroStat icon={<Zap className="h-3.5 w-3.5" />} label={t("生成速度")} value={formatSpeed(genSpeed)} />
            <HeroStat icon={<TrendingUp className="h-3.5 w-3.5" />} label={t("运行时长")} value={runtime} />
          </div>

          <div className="relative mt-auto flex flex-wrap items-center gap-2 pt-5">
            {active && active.state !== "failed" ? (
              <>
                <button
                  type="button"
                  onClick={() => void handleStop()}
                  disabled={stopping}
                  className={cx(heroPrimaryBtn, "text-rose-700 hover:bg-rose-50")}
                >
                  <Square className="h-3.5 w-3.5 fill-current" />
                  {stopping ? t("正在停止…") : t("停止服务")}
                </button>
                <button
                  type="button"
                  onClick={() => void api.openLlamaWebui().catch((err) => toast("error", errText(err)))}
                  className={heroGhostBtn}
                >
                  <Sparkles className="h-3.5 w-3.5 text-neutral-200" />
                  {t("打开 WebUI")}</button>
                <button
                  type="button"
                  onClick={() => void handleOpenLog()}
                  data-tooltip={active.log_file}
                  className={heroGhostBtn}
                >
                  <FolderOpen className="h-3.5 w-3.5 text-neutral-200" />
                  {t("查看日志")}</button>
                <button
                  type="button"
                  onClick={() => setLogOpen(true)}
                  data-tooltip={t("实时显示 llama-server 最后 200 行日志")}
                  className={heroGhostBtn}
                >
                  <Terminal className="h-3.5 w-3.5 text-neutral-200" />
                  {t("实时日志")}</button>
              </>
            ) : (
              <>
                <button
                  ref={quickTriggerRef}
                  type="button"
                  onClick={toggleQuickMenu}
                  disabled={startingModelId !== null}
                  aria-haspopup="menu"
                  aria-expanded={menuOpen}
                  data-tooltip={t("下拉列出全部模型，选中后使用默认参数立即启动")}
                  className={cx(
                    heroPrimaryBtn,
                    "text-slate-900 hover:bg-neutral-100 disabled:cursor-not-allowed",
                  )}
                >
                  {startingModelId !== null ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-neutral-700" />
                  ) : (
                    <Sparkles className="h-3.5 w-3.5 text-neutral-700" />
                  )}
                  {startingModelId !== null ? t("正在启动…") : active ? t("重新选择模型") : t("选择模型")}
                  {startingModelId === null && (
                    <ChevronDown className={cx("h-3 w-3 transition-transform", menuOpen && "rotate-180")} />
                  )}
                </button>
                <button type="button" onClick={() => onNavigate("sessions")} className={heroGhostBtn}>
                  <MessageSquareText className="h-3.5 w-3.5 text-neutral-200" />
                  {t("查看会话")}</button>
                {active?.log_file && (
                  <button
                    type="button"
                    onClick={() => void handleOpenLog()}
                    data-tooltip={active.log_file}
                    className={heroGhostBtn}
                  >
                    <FolderOpen className="h-3.5 w-3.5 text-neutral-200" />
                    {t("查看日志")}</button>
                )}
                {active?.log_file && (
                  <button
                    type="button"
                    onClick={() => setLogOpen(true)}
                    data-tooltip={t("实时显示 llama-server 最后 200 行日志")}
                    className={heroGhostBtn}
                  >
                    <Terminal className="h-3.5 w-3.5 text-neutral-200" />
                    {t("实时日志")}</button>
                )}
                {active?.state === "failed" && (
                  <button
                    type="button"
                    onClick={() => void handleStop()}
                    disabled={stopping}
                    className={cx(heroTextBtn, "disabled:opacity-60")}
                  >
                    {t("清除失败状态")}</button>
                )}
              </>
            )}
            <button
              type="button"
              onClick={() => (lan.enabled ? lan.disable() : lan.requestEnable())}
              disabled={lan.pending || !lan.status}
              data-tooltip={
                lan.enabled
                  ? t("局域网访问已开启 · 点击关闭并移除防火墙规则（会触发 UAC）")
                  : t("允许局域网设备访问代理端口：创建防火墙规则（会触发 UAC）")
              }
              className={cx(
                lan.enabled ? heroLanOnBtn : cx(heroGhostBtn, "disabled:cursor-not-allowed disabled:opacity-60"),
              )}
            >
              {lan.pending ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : lan.enabled ? (
                <Wifi className="h-3.5 w-3.5 text-emerald-300" />
              ) : (
                <WifiOff className="h-3.5 w-3.5 text-neutral-200" />
              )}
              {lan.pending ? t("处理中…") : lan.enabled ? t("局域网已开启") : t("开启局域网")}
            </button>
          </div>
        </div>

        {/* Global stats */}
        <Card className="flex flex-col p-5 xl:col-span-3">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h3 className="text-[15px] font-semibold text-slate-900">{t("全局累计")}</h3>
              <p className="mt-0.5 text-xs text-slate-500">{t("跨模型、跨重启持续累加")}</p>
            </div>
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600">
              <TrendingUp className="h-[18px] w-[18px]" />
            </div>
          </div>

          <div className="mt-4 flex flex-1 flex-col justify-center gap-2.5">
            <GlobalStatRow
              label="Prompt Tokens"
              value={global ? formatTokens(global.total_prompt_tokens) : "0"}
              raw={global ? formatNumber(global.total_prompt_tokens) : "0"}
              accent="bg-indigo-500"
            />
            <GlobalStatRow
              label="Generated Tokens"
              value={global ? formatTokens(global.total_generated_tokens) : "0"}
              raw={global ? formatNumber(global.total_generated_tokens) : "0"}
              accent="bg-violet-500"
            />
            <GlobalStatRow
              label={t("请求数")}
              value={global ? formatNumber(global.total_requests) : "0"}
              raw=""
              accent="bg-sky-500"
            />
          </div>
        </Card>

        {/* Hardware usage */}
        <HardwareCard hardware={hardware} />
      </div>

      {/* Row 2: proxy / agent access + live session metrics */}
      <div className="mt-5 grid grid-cols-1 gap-5 xl:grid-cols-12">
        <Card className="flex flex-col p-5 xl:col-span-5">
          <div className="flex min-w-0 items-start gap-3">
            <div
              className={cx(
                "flex h-9 w-9 shrink-0 items-center justify-center rounded-xl",
                proxy?.running ? "bg-emerald-50 text-emerald-600" : "bg-slate-100 text-slate-500",
              )}
            >
              <Network className="h-[18px] w-[18px]" />
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-[15px] font-semibold text-slate-900">{t("代理服务 · Agent 接入")}</h3>
                {proxy === null ? (
                  <Badge tone="slate">{t("查询中…")}</Badge>
                ) : proxy.running ? (
                  <Badge tone="emerald">
                    <Dot tone="emerald" />
                    {t("运行中 · :{bound_port}", { bound_port: proxy.bound_port ?? "—" })}</Badge>
                ) : (
                  <Badge tone="rose">{t("未监听")}</Badge>
                )}
                {proxy && (
                  <span className="text-[11.5px] text-slate-500" data-tooltip={t("当前正在转发中的请求数量")}>
                    {t("在途请求")}{" "}<span className="font-mono tabular-nums text-slate-700">{proxy.in_flight}</span>
                  </span>
                )}
              </div>
              <p className="mt-1 text-xs leading-5 text-slate-900">
                {t("OpenAI 兼容入口：Agent 扫描模型时会拿到全部 {length}个已登记模型；在请求的", { length: models.length })}{" "}<span className="font-mono text-[11.5px]">model</span> {t("字段指定不同模型时自动切换活跃实例。")}</p>
            </div>
          </div>
          {proxy ? (
            <div className="mt-4 flex flex-1 flex-col justify-center gap-2">
              <CopyAddressRow label="OpenAI Base URL" value={proxy.local_base_url} />
              {proxy.lan_base_url && <CopyAddressRow label={t("局域网 Base URL")} value={proxy.lan_base_url} />}
              <CopyAddressRow label={t("Agent 配置发现")} value={proxy.agent_config_url} />
              <AgentPromptRow localBaseUrl={proxy.local_base_url} />
            </div>
          ) : (
            <div className="mt-4 rounded-xl border border-dashed border-slate-200 bg-slate-50/60 px-3.5 py-3 text-[12px] text-slate-400">
              {t("正在获取代理服务状态…")}</div>
          )}
          {proxy?.error && (
            <p className="mt-3 break-words rounded-lg bg-rose-50 px-3 py-2 text-[12px] leading-5 text-rose-600">
              {proxy.error}
            </p>
          )}
        </Card>
        <SessionCard active={active} onNavigate={onNavigate} />
      </div>

      {/* Row 3: model library overview */}
      <Card className="mt-5 flex flex-col p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h3 className="text-[15px] font-semibold text-slate-900">{t("模型库")}</h3>
            <p className="mt-0.5 text-xs text-slate-500">
              {models.length > 0 ? (
                <>
                  {t("共 {length}个模型 · 占用 {formatBytes}磁盘空间", { length: models.length, formatBytes: formatBytes(totalSize) })}</>
              ) : (
                t("尚未登记任何 GGUF 模型")
              )}
            </p>
          </div>
          <div className="flex items-center gap-2.5">
            {models.length > 0 && (
              <Button
                variant="ghost"
                size="sm"
                icon={<ArrowRight className="h-3.5 w-3.5" />}
                onClick={() => onNavigate("models")}
              >
                {t("管理全部模型")}</Button>
            )}
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-violet-50 text-violet-600">
              <Boxes className="h-[18px] w-[18px]" />
            </div>
          </div>
        </div>

        {models.length === 0 ? (
          <div className="mt-4 flex flex-col items-start justify-center rounded-xl border border-dashed border-slate-200 bg-slate-50/60 px-5 py-5">
            <div className="flex items-center gap-2 text-[13px] font-medium text-slate-700">
              <FileStack className="h-4 w-4 text-slate-400" />
              {t("还没有模型")}</div>
            <p className="mt-1.5 max-w-md text-xs leading-5 text-slate-500">
              {t("前往「模型」页扫描本地目录，自动发现 GGUF 模型文件（支持分片合并与文件头校验）。")}</p>
            <Button
              variant="secondary"
              size="sm"
              className="mt-4"
              icon={<ArrowRight className="h-3.5 w-3.5" />}
              onClick={() => onNavigate("models")}
            >
              {t("去添加模型")}</Button>
          </div>
        ) : (
          <div className="mt-4 grid grid-cols-1 gap-2.5 sm:grid-cols-2 xl:grid-cols-4">
            {models.slice(0, 4).map((m) => (
              <ModelMiniRow
                key={m.id}
                model={m}
                active={active?.model_id === m.id && active.state === "running"}
                onClick={() => requestSwitchModel(m)}
              />
            ))}
          </div>
        )}
      </Card>

      <QuickStartMenu
        open={menuOpen}
        anchor={menuAnchor}
        models={models}
        activeModelId={
          active && (active.state === "running" || active.state === "starting" || active.state === "stopping")
            ? active.model_id
            : null
        }
        startingModelId={startingModelId}
        onClose={closeQuickMenu}
        onSelect={(m) => void handleQuickStart(m)}
        onGoModels={() => {
          setMenuOpen(false);
          onNavigate("models");
        }}
      />

      <LanAccessConfirmModal
        open={lan.confirmOpen}
        pending={lan.pending}
        port={proxy?.configured_port ?? 18080}
        ruleName={lan.status?.firewall_rule_name ?? "LlamaValet-Proxy"}
        onCancel={lan.cancelConfirm}
        onConfirm={lan.confirmEnable}
      />

      <LogModal open={logOpen} onClose={() => setLogOpen(false)} instance={active} />

      <SwitchModelConfirmModal
        target={switchTarget}
        activeName={
          active && (active.state === "running" || active.state === "starting") ? active.model_name : null
        }
        switching={switchTarget !== null && startingModelId === switchTarget.id}
        onCancel={() => setSwitchTarget(null)}
        onConfirm={() => void confirmSwitchModel()}
      />
    </div>
  );
}

function SessionCard({ active, onNavigate }: { active: ActiveInstance | null; onNavigate: (page: PageKey) => void }) {
  const { t } = useI18n();
  const snapshot = active?.snapshot ?? null;
  const running = active?.state === "running";
  const kvAvailable = snapshot?.kv_cache_usage_ratio != null;
  const slots = snapshot?.concurrent_slots ?? null;
  const genSpeed =
    snapshot?.live_generation_tps ??
    (snapshot && snapshot.generated_tokens_total > 0 ? snapshot.predicted_tokens_seconds : null);
  const liveTokens = snapshot?.live_generation_tokens ?? null;

  return (
    <Card className="flex flex-col p-5 xl:col-span-7">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-[15px] font-semibold text-slate-900">{t("会话 · 实时推理指标")}</h3>
            {active && (
              <Badge tone={STATE_META[active.state].tone}>
                <Dot tone={STATE_META[active.state].tone} pulse={running || active.state === "starting"} />
                {STATE_META[active.state].label}
              </Badge>
            )}
            {snapshot && (
              <span className="text-[11px] text-slate-400" data-tooltip={t("最近一次 /metrics 采样：{sampled_at}", { sampled_at: snapshot.sampled_at })}>
                {t("采样 {slice}", { slice: snapshot.sampled_at.slice(11, 19) })}</span>
            )}
          </div>
          <p className="mt-0.5 text-xs text-slate-500">{t("来自 llama-server /metrics 与 /slots，每秒采集")}</p>
        </div>
        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-sky-50 text-sky-600">
          <Activity className="h-[18px] w-[18px]" />
        </div>
      </div>

      {!active ? (
        <div className="mt-4 flex flex-1 flex-col items-start justify-center rounded-xl border border-dashed border-slate-200 bg-slate-50/60 px-5 py-6">
          <div className="flex items-center gap-2 text-[13px] font-medium text-slate-700">
            <Gauge className="h-4 w-4 text-slate-400" />
            {t("暂无活跃会话")}</div>
          <p className="mt-1.5 max-w-md text-xs leading-5 text-slate-500">
            {t("启动模型并发起对话后，这里实时显示 prompt / generated tokens、prompt 与生成速度、KV Cache 占用和并发槽位。")}</p>
          <Button
            variant="secondary"
            size="sm"
            className="mt-4"
            icon={<ArrowRight className="h-3.5 w-3.5" />}
            onClick={() => onNavigate("models")}
          >
            {t("去启动模型")}</Button>
        </div>
      ) : !running ? (
        <div className="mt-4 flex flex-1 items-center rounded-xl border border-dashed border-slate-200 bg-slate-50/60 px-5 py-6 text-[12.5px] text-slate-500">
          {active.state === "failed"
            ? t("实例未成功运行，暂无推理指标。可在模型页重新启动或清除失败状态。")
            : t("实例正在启动，就绪后开始每秒采集 /metrics 指标。")}
        </div>
      ) : !snapshot ? (
        <div className="mt-4 flex flex-1 items-center rounded-xl border border-dashed border-slate-200 bg-slate-50/60 px-5 py-6 text-[12.5px] text-slate-500">
          <Loader2 className="mr-2 h-4 w-4 animate-spin text-indigo-500" />
          {t("等待首次 /metrics 采样…")}</div>
      ) : (
        <>
          <div className="mt-4 grid grid-cols-2 gap-2.5 sm:grid-cols-3">
            <MetricTile
              label="Prompt Tokens"
              value={formatNumber(snapshot.prompt_tokens_total)}
              hint={t("本实例累计处理的 prompt tokens（llamacpp:prompt_tokens_total）")}
            />
            <MetricTile
              label="Generated Tokens"
              value={formatNumber(snapshot.generated_tokens_total)}
              hint={t("本实例累计生成的 tokens（llamacpp:tokens_predicted_total）")}
            />
            <MetricTile
              label={t("并发槽位")}
              value={slots ? `${slots[0]} / ${slots[1]}` : "—"}
              hint={t("来自 /slots：正在处理中的槽位 / 总槽位")}
            />
            <MetricTile
              label={t("Prompt 速度")}
              value={formatSpeed(snapshot.prompt_tokens_seconds)}
              hint="llamacpp:prompt_tokens_seconds（tokens/s）"
            />
            <MetricTile
              label={t("生成速度")}
              value={formatSpeed(genSpeed)}
              accent
              hint={
                snapshot.live_generation_tps != null
                  ? t("生成中实时速度：/slots next_token.n_decoded 差分（tokens/s）")
                  : t("最近完成的请求速度：llamacpp:predicted_tokens_seconds（tokens/s）")
              }
            />
            <MetricTile
              label="KV Cache"
              value={kvAvailable ? formatRatioPercent(snapshot.kv_cache_usage_ratio, 1) : "—"}
              hint={
                kvAvailable
                  ? "llamacpp:kv_cache_usage_ratio"
                  : t("当前 llama.cpp 构建未导出 kv_cache_usage_ratio（见 docs/llama-cpp-compat.md）")
              }
            />
          </div>
          <div className="mt-auto flex flex-wrap items-center gap-x-4 gap-y-2 pt-4 text-[11.5px] text-slate-500">
            <span>
              {t("正在处理请求")}{" "}<span className="font-mono tabular-nums text-slate-700">{snapshot.requests_processing}</span>
              {liveTokens != null && (
                <span className="ml-1.5 text-slate-400">
                  {t("· 本请求已解码")}{" "}<span className="font-mono tabular-nums text-slate-600">{formatNumber(liveTokens)}</span> tokens
                </span>
              )}
            </span>
            <span>
              {t("排队请求")}{" "}<span className="font-mono tabular-nums text-slate-700">{snapshot.requests_deferred}</span>
            </span>
            {slots && slots[1] > 0 && (
              <span className="min-w-[120px] flex-1">
                <UsageBar ratio={slots[0] / slots[1]} tone="bg-sky-500" />
              </span>
            )}
          </div>
        </>
      )}
    </Card>
  );
}

function HardwareCard({ hardware }: { hardware: HardwareStats | null }) {
  const { t } = useI18n();
  const cpu = hardware?.cpu_usage_percent ?? null;
  const memRatio = hardware && hardware.memory_total_bytes > 0 ? hardware.memory_used_bytes / hardware.memory_total_bytes : null;
  const gpuMemRatio =
    hardware && hardware.gpu_memory_total_bytes && hardware.gpu_memory_total_bytes > 0
      ? (hardware.gpu_memory_used_bytes ?? 0) / hardware.gpu_memory_total_bytes
      : null;

  return (
    <Card className="flex flex-col p-5 xl:col-span-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="text-[15px] font-semibold text-slate-900">{t("硬件占用")}</h3>
          <p className="mt-0.5 text-xs text-slate-500">{t("每 2 秒采样 · CPU / 内存 / GPU")}</p>
        </div>
        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-emerald-50 text-emerald-600">
          <Cpu className="h-[18px] w-[18px]" />
        </div>
      </div>

      {!hardware ? (
        <div className="mt-4 flex flex-1 items-center rounded-xl border border-dashed border-slate-200 bg-slate-50/60 px-5 py-6 text-[12.5px] text-slate-500">
          <Loader2 className="mr-2 h-4 w-4 animate-spin text-indigo-500" />
          {t("正在采样硬件占用…")}</div>
      ) : (
        <div className="mt-4 flex flex-1 flex-col justify-center gap-3">
          <HardwareMetric
            icon={<Cpu className="h-3.5 w-3.5 text-indigo-500" />}
            label="CPU"
            value={formatPercentValue(cpu)}
            ratio={cpu != null ? cpu / 100 : null}
            tone="bg-indigo-500"
            hint={t("GetSystemTimes 差分 · 平均所有核心")}
          />
          <HardwareMetric
            icon={<MemoryStick className="h-3.5 w-3.5 text-emerald-500" />}
            label={t("内存")}
            value={`${formatBytes(hardware.memory_used_bytes)} / ${formatBytes(hardware.memory_total_bytes)}`}
            ratio={memRatio}
            tone="bg-emerald-500"
            hint={t("已用 / 总物理内存（GlobalMemoryStatusEx）")}
          />
          {hardware.gpu_available ? (
            <div className="space-y-2.5 rounded-xl border border-slate-100 bg-slate-50/60 px-3.5 py-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-1.5 text-[11.5px] font-medium text-slate-600">
                  <Zap className="h-3.5 w-3.5 shrink-0 text-violet-500" />
                  <span className="truncate" data-tooltip={hardware.gpu_name ?? "NVIDIA GPU"}>
                    {hardware.gpu_name ?? "NVIDIA GPU"}
                  </span>
                </div>
                {hardware.gpu_temperature_c != null && (
                  <span className="shrink-0 rounded-full bg-white px-2 py-0.5 text-[10.5px] tabular-nums text-slate-500 ring-1 ring-slate-200">
                    {hardware.gpu_temperature_c.toFixed(0)} °C
                  </span>
                )}
              </div>
              <HardwareBar
                label={t("GPU 利用率")}
                value={formatPercentValue(hardware.gpu_utilization_percent)}
                ratio={hardware.gpu_utilization_percent != null ? hardware.gpu_utilization_percent / 100 : null}
                tone="bg-violet-500"
              />
              <HardwareBar
                label={t("显存")}
                value={`${formatBytes(hardware.gpu_memory_used_bytes ?? 0)} / ${formatBytes(hardware.gpu_memory_total_bytes ?? 0)}`}
                ratio={gpuMemRatio}
                tone="bg-sky-500"
              />
            </div>
          ) : (
            <p className="rounded-xl border border-dashed border-slate-200 bg-slate-50/60 px-3.5 py-2.5 text-[11.5px] leading-5 text-slate-400">
              {t("未检测到 NVIDIA GPU（nvidia-smi 不可用），已隐藏 GPU 监控。")}</p>
          )}
        </div>
      )}
    </Card>
  );
}

function HardwareMetric({
  icon,
  label,
  value,
  ratio,
  tone,
  hint,
}: {
  icon: ReactNode;
  label: string;
  value: string;
  ratio: number | null;
  tone: string;
  hint: string;
}) {
  return (
    <div data-tooltip={hint}>
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 text-[12px] font-medium text-slate-600">
          {icon}
          {label}
        </span>
        <span className="font-mono text-[12px] tabular-nums text-slate-800">{value}</span>
      </div>
      <UsageBar ratio={ratio} tone={tone} className="mt-1.5" />
    </div>
  );
}

function HardwareBar({
  label,
  value,
  ratio,
  tone,
}: {
  label: string;
  value: string;
  ratio: number | null;
  tone: string;
}) {
  return (
    <div>
      <div className="flex items-center justify-between gap-2 text-[11.5px]">
        <span className="text-slate-500">{label}</span>
        <span className="font-mono tabular-nums text-slate-700">{value}</span>
      </div>
      <UsageBar ratio={ratio} tone={tone} className="mt-1" />
    </div>
  );
}

function UsageBar({ ratio, tone, className }: { ratio: number | null | undefined; tone: string; className?: string }) {
  const pct = ratio == null || !Number.isFinite(ratio) ? 0 : Math.max(0, Math.min(1, ratio)) * 100;
  return (
    <div className={cx("h-1.5 w-full overflow-hidden rounded-full bg-slate-200/70", className)}>
      <div className={cx("h-full rounded-full transition-[width] duration-500", tone)} style={{ width: `${pct}%` }} />
    </div>
  );
}

function MetricTile({
  label,
  value,
  hint,
  accent,
}: {
  label: string;
  value: string;
  hint?: string;
  accent?: boolean;
}) {
  return (
    <div
      data-tooltip={hint}
      className={cx(
        "rounded-xl border px-3.5 py-3 transition-colors",
        accent ? "border-indigo-200 bg-indigo-50/50" : "border-slate-100 bg-slate-50/60",
      )}
    >
      <div className="text-[11px] font-medium text-slate-500">{label}</div>
      <div
        className={cx(
          "mt-1 truncate text-[16px] font-semibold tabular-nums leading-tight",
          accent ? "text-indigo-700" : "text-slate-900",
        )}
      >
        {value}
      </div>
    </div>
  );
}

function HeroStat({ icon, label, value }: { icon: ReactNode; label: string; value: string }) {
  return (
    <div className="min-w-0 rounded-xl border border-white/10 bg-white/[0.06] px-3 py-2.5 backdrop-blur">
      <div className="flex items-center gap-1.5 text-[11px] text-neutral-200/70">
        {icon}
        <span>{label}</span>
      </div>
      <div className="mt-1 truncate text-[15px] font-semibold tabular-nums leading-tight text-white/95">{value}</div>
    </div>
  );
}

function GlobalStatRow({
  label,
  value,
  raw,
  accent,
}: {
  label: string;
  value: string;
  raw: string;
  accent: string;
}) {
  return (
    <div className="flex items-center gap-3 rounded-xl border border-slate-100 bg-slate-50/60 px-3 py-2.5">
      <span className={`h-7 w-1 shrink-0 rounded-full ${accent}`} />
      <div className="min-w-0 flex-1">
        <div className="text-[11.5px] font-medium text-slate-500">{label}</div>
        <div className="mt-0.5 text-[16px] font-semibold tabular-nums leading-tight text-slate-900">{value}</div>
      </div>
      {raw && <span className="self-end pb-0.5 text-[11px] tabular-nums text-slate-400">{raw}</span>}
    </div>
  );
}

function ModelMiniRow({ model, active, onClick }: { model: ModelEntry; active: boolean; onClick: () => void }) {
  const { t } = useI18n();
  return (
    <button
      type="button"
      onClick={onClick}
      data-tooltip={t("点击切换到「{name}」", { name: model.name })}
      className={cx(
        "flex w-full items-center gap-2.5 rounded-xl border px-3 py-2.5 text-left transition active:scale-[0.995]",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/40",
        active
          ? "border-emerald-200 bg-emerald-50/50 hover:border-emerald-300 hover:bg-emerald-50/80"
          : "border-slate-100 bg-slate-50/50 hover:border-indigo-200 hover:bg-indigo-50/40",
      )}
    >
      <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-white text-indigo-500 ring-1 ring-slate-200">
        <FileStack className="h-4 w-4" />
      </div>
      <div className="min-w-0 flex-1">
        <div className="truncate text-[13px] font-medium text-slate-800">{model.name}</div>
        <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-slate-500">
          {active && <Badge tone="emerald">{t("运行中")}</Badge>}
          <span className="truncate">
            <span className="tabular-nums">{formatBytes(model.size_bytes)}</span>
            <span className="mx-1 text-slate-300">·</span>
            ctx {model.ctx_size}
            {model.shard_count > 1 && (
              <>
                <span className="mx-1 text-slate-300">·</span>
                {t("{shard_count}分片", { shard_count: model.shard_count })}</>
            )}
          </span>
        </div>
      </div>
      {model.quantization ? (
        <Badge tone="violet" className="shrink-0">
          {model.quantization}
        </Badge>
      ) : (
        <Badge tone="slate" className="shrink-0">
          {t("未知量化")}</Badge>
      )}
    </button>
  );
}

function SwitchModelConfirmModal({
  target,
  activeName,
  switching,
  onCancel,
  onConfirm,
}: {
  target: ModelEntry | null;
  activeName: string | null;
  switching: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const { t } = useI18n();
  if (!target) return null;
  const runningOther = Boolean(activeName && activeName !== target.name);
  const description = runningOther
    ? t("当前正在运行「{current}」。是否直接切换到「{name}」？切换会停止当前实例并启动新模型。", {
        current: activeName ?? "",
        name: target.name,
      })
    : t("是否直接启动并切换到「{name}」？", { name: target.name });
  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-[2px]">
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t("切换到「{name}」", { name: target.name })}
        className="animate-modal-in w-full max-w-sm rounded-2xl bg-white p-5 shadow-2xl shadow-slate-900/25 ring-1 ring-slate-900/5"
      >
        <div className="flex items-start gap-3">
          <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600">
            <Sparkles className="h-4 w-4" />
          </div>
          <div className="min-w-0 flex-1">
            <h3 className="text-[14px] font-semibold text-slate-900">
              {t("切换到「{name}」", { name: target.name })}
            </h3>
            <p className="mt-1.5 text-[12.5px] leading-5 text-slate-600">{description}</p>
            <p className="mt-1 text-[11.5px] leading-5 text-slate-500">
              {t("切换后将使用该模型的默认参数（上下文 {ctx}）启动 llama-server。", { ctx: target.ctx_size })}
            </p>
            <div className="mt-4 flex items-center justify-end gap-2">
              <Button
                variant="ghost"
                size="sm"
                disabled={switching}
                data-tooltip={t("关闭弹窗，不切换当前模型")}
                onClick={onCancel}
              >
                {t("取消")}
              </Button>
              <Button
                variant="primary"
                size="sm"
                icon={switching ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
                loading={switching}
                data-tooltip={t("停止当前实例并启动「{name}」作为新的活跃模型", { name: target.name })}
                onClick={onConfirm}
              >
                {switching ? t("正在切换…") : t("切换模型")}
              </Button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
