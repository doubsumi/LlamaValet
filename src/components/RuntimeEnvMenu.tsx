import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import {
  AlertTriangle,
  ChevronDown,
  CheckCircle2,
  FolderOpen,
  Loader2,
  Radar,
  Save,
  Server,
  ShieldCheck,
  X,
} from "lucide-react";
import { Button, Field, cx, inputClass } from "./ui";
import { useToast } from "./toast";
import { api, errText, type Config } from "../lib/api";
import { t, useI18n } from "../lib/i18n";
import { backendShortLabel } from "../lib/recommendation";

const PANEL_WIDTH = 440;

function validatePort(raw: string): string | null {
  const port = Number(raw);
  if (!raw.trim() || !Number.isInteger(port) || port < 1024 || port > 65535) {
    return t("代理端口需为 1024-65535 之间的整数");
  }
  if (port === 8080) return t("8080 是 llama-server 专用端口，请改用其他端口");
  return null;
}

/**
 * Dashboard header runtime quick panel (GUI design principles §10).
 * Trigger shows proxy + llama-server status; clicking opens a portal popover to edit
 * the proxy port and llama-server path without leaving the Dashboard.
 */
export function RuntimeEnvMenu({
  config,
  proxyRunning,
  proxyPort,
  onOpenSettings,
}: {
  /** Latest saved config (shared ["config"] query cache); panel edits are applied via set_config. */
  config: Config | null;
  proxyRunning: boolean;
  proxyPort: number;
  onOpenSettings: () => void;
}) {
  const { t } = useI18n();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [style, setStyle] = useState<{ left: number; top: number; width: number; maxHeight: number } | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  // True while a native file dialog is open (the WebView window blurs when it appears).
  const nativeDialogRef = useRef(false);

  const [port, setPort] = useState("");
  const [serverPath, setServerPath] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [finding, setFinding] = useState(false);
  const [foundPaths, setFoundPaths] = useState<string[] | null>(null);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null);

  const serverConfigured = Boolean(config?.llama_server_path?.trim());
  const backendQuery = useQuery({
    queryKey: ["llamaBackend", config?.llama_server_path ?? ""],
    queryFn: () => api.getLlamaServerBackend(config?.llama_server_path ?? ""),
    enabled: serverConfigured,
    staleTime: 15000,
  });
  const planQuery = useQuery({
    queryKey: ["llamaVariantPlan"],
    queryFn: api.getLlamaVariantPlan,
    enabled: serverConfigured || open,
    staleTime: 60000,
  });
  const backend = backendQuery.data ?? null;
  const portError = validatePort(port);
  const dirty = Boolean(
    config && (Number(port) !== config.proxy_port || serverPath.trim() !== config.llama_server_path),
  );

  const resetDraft = (cfg: Config | null) => {
    setPort(cfg ? String(cfg.proxy_port) : "");
    setServerPath(cfg?.llama_server_path ?? "");
    setSaveError(null);
    setFoundPaths(null);
    setTestResult(null);
  };

  const openPanel = () => {
    const cached = queryClient.getQueryData<Config>(["config"]) ?? config;
    resetDraft(cached);
    void queryClient.invalidateQueries({ queryKey: ["config"] });
    setOpen(true);
  };

  const closePanel = () => {
    setOpen(false);
    setFoundPaths(null);
    setSaveError(null);
  };

  const togglePanel = () => {
    if (open) closePanel();
    else openPanel();
  };

  // Anchor the popover below the trigger, right-aligned so it never leaves the viewport.
  useEffect(() => {
    if (!open || !triggerRef.current) {
      setStyle(null);
      return;
    }
    const update = () => {
      const anchor = triggerRef.current;
      if (!anchor) return;
      const r = anchor.getBoundingClientRect();
      const width = Math.min(PANEL_WIDTH, window.innerWidth - 16);
      const left = Math.min(Math.max(8, r.right - width), Math.max(8, window.innerWidth - width - 8));
      const top = Math.min(r.bottom + 8, Math.max(8, window.innerHeight - 120));
      setStyle({ left, top, width, maxHeight: Math.max(180, window.innerHeight - top - 12) });
    };
    update();
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    return () => {
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
    };
  }, [open]);

  // Close on outside click / Escape / window blur; drop stale lookup results.
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (panelRef.current?.contains(target)) return;
      if (triggerRef.current?.contains(target)) return;
      setOpen(false);
      setFoundPaths(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        setFoundPaths(null);
        triggerRef.current?.focus();
      }
    };
    const onBlur = () => {
      if (nativeDialogRef.current) return;
      setOpen(false);
      setFoundPaths(null);
    };
    document.addEventListener("mousedown", onPointerDown, true);
    window.addEventListener("keydown", onKey);
    window.addEventListener("blur", onBlur);
    return () => {
      document.removeEventListener("mousedown", onPointerDown, true);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("blur", onBlur);
    };
  }, [open]);

  const runTest = async (path: string) => {
    if (!path.trim()) {
      setTestResult({ ok: false, text: t("请先填写或选择 llama-server.exe 的路径") });
      return;
    }
    setTesting(true);
    setTestResult(null);
    try {
      const version = await api.testLlamaServer(path);
      setTestResult({ ok: true, text: version });
    } catch (err) {
      setTestResult({ ok: false, text: errText(err) });
    } finally {
      setTesting(false);
    }
  };

  const browseServer = async () => {
    nativeDialogRef.current = true;
    try {
      const picked = await openDialog({
        multiple: false,
        directory: false,
        title: t("选择 llama-server.exe"),
        filters: [{ name: t("可执行文件"), extensions: ["exe"] }],
      });
      if (typeof picked === "string") {
        setServerPath(picked);
        setTestResult(null);
        void runTest(picked);
      }
    } catch (err) {
      toast("error", errText(err));
    } finally {
      nativeDialogRef.current = false;
    }
  };

  const findServer = async () => {
    setFinding(true);
    setFoundPaths(null);
    try {
      const paths = await api.findLlamaServer();
      if (paths.length === 0) {
        toast("error", t("未找到 llama-server.exe：请点击「浏览…」手动选择，或到设置页查看下载引导"));
        return;
      }
      if (paths.length === 1) {
        setServerPath(paths[0]);
        toast("success", t("已自动定位并填入：{p}", { p: paths[0] }));
        void runTest(paths[0]);
      } else {
        setFoundPaths(paths);
      }
    } catch (err) {
      toast("error", errText(err));
    } finally {
      setFinding(false);
    }
  };

  const save = async () => {
    if (!config || portError || saving) return;
    setSaving(true);
    setSaveError(null);
    try {
      const next: Config = {
        ...config,
        proxy_port: Number(port),
        llama_server_path: serverPath.trim(),
      };
      const saved = await api.setConfig(next);
      queryClient.setQueryData(["config"], saved);
      void queryClient.invalidateQueries({ queryKey: ["proxyStatus"] });
      void queryClient.invalidateQueries({ queryKey: ["lanStatus"] });
      const portChanged = saved.proxy_port !== config.proxy_port;
      const serverChanged = saved.llama_server_path !== config.llama_server_path;
      const parts: string[] = [];
      if (portChanged) parts.push(t("代理端口已切换为 :{proxy_port}", { proxy_port: saved.proxy_port }));
      if (serverChanged) parts.push(saved.llama_server_path ? t("llama-server 路径已更新") : t("已清空 llama-server 路径"));
      toast("success", parts.length > 0 ? t("运行环境已保存：{join}", { join: parts.join("，") }) : t("运行环境已保存"));
      setOpen(false);
    } catch (err) {
      const text = errText(err);
      setSaveError(text);
      toast("error", text);
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={togglePanel}
        aria-haspopup="dialog"
        aria-expanded={open}
        data-tooltip={t("运行环境 · 点击快速修改代理端口与 llama-server 配置")}
        className={cx(
          "group inline-flex h-10 items-center gap-2.5 rounded-2xl border bg-white px-3.5 text-left shadow-[0_1px_2px_rgba(15,23,42,0.04)] transition",
          "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/40 active:scale-[0.985]",
          open ? "border-indigo-300 bg-indigo-50/40" : "border-slate-200/80 hover:border-indigo-300 hover:bg-indigo-50/30",
        )}
      >
        <span className="text-[10.5px] font-semibold uppercase tracking-[0.14em] text-slate-400">
          {t("运行环境")}</span>
        <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-slate-700">
          <span className={cx("h-1.5 w-1.5 rounded-full", proxyRunning ? "bg-emerald-500" : "bg-rose-500")} />
          {t("代理")}{" "}<span className="font-mono tabular-nums">:{proxyPort}</span>
        </span>
        <span className="h-3.5 w-px bg-slate-200" />
        <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-slate-700">
          <span className={cx("h-1.5 w-1.5 rounded-full", serverConfigured ? "bg-emerald-500" : "bg-slate-400")} />
          llama-server
          <span className={serverConfigured ? "text-slate-500" : "text-amber-600"}>
            {serverConfigured ? t("已配置") : t("未配置")}
          </span>
        </span>
        {serverConfigured && backend && backendShortLabel(backend.backend) && (
          <>
            <span className="h-3.5 w-px bg-slate-200" />
            <span
              className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-500"
              data-tooltip={
                backend.cuda_dlls_missing
                  ? t("CUDA 版 llama-server 缺少运行库 DLLs（cudart / cublas）")
                  : t("llama-server 后端：{backend}", { backend: backendShortLabel(backend.backend) })
              }
            >
              <span
                className={cx(
                  "h-1.5 w-1.5 rounded-full",
                  backend.backend === "cpu" ? "bg-slate-400" : "bg-indigo-500",
                )}
              />
              {backendShortLabel(backend.backend)}
              {backend.cuda_dlls_missing ? " !" : ""}
            </span>
          </>
        )}
        <ChevronDown
          className={cx(
            "h-3.5 w-3.5 text-slate-400 transition-transform group-hover:text-indigo-500",
            open && "rotate-180 text-indigo-500",
          )}
        />
      </button>

      {open &&
        style &&
        createPortal(
          <div
            ref={panelRef}
            role="dialog"
            aria-label={t("运行环境快捷设置")}
            style={style}
            className="app-scroll fixed z-[55] overflow-y-auto rounded-2xl border border-slate-200 bg-white shadow-2xl shadow-slate-900/15 ring-1 ring-slate-900/5"
          >
            <div className="flex items-start justify-between gap-3 border-b border-slate-100 px-4 pb-3 pt-3.5">
              <div className="min-w-0">
                <div className="text-[13px] font-semibold text-slate-900">{t("运行环境 · 快速配置")}</div>
                <div className="mt-0.5 text-[11.5px] leading-4 text-slate-500">
                  {t("修改代理端口或 llama-server 路径，保存后立即生效")}</div>
              </div>
              <button
                type="button"
                onClick={closePanel}
                aria-label={t("关闭")}
                className="-mr-1 rounded-lg p-1 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>

            <div className="space-y-3.5 px-4 py-4">
              <Field label={t("代理端口 (proxy_port)")} error={portError ?? undefined}>
                <input
                  className={cx(
                    inputClass,
                    "h-8 font-mono text-[12.5px] tabular-nums",
                    portError && "border-rose-300 focus:border-rose-400 focus:ring-rose-500/20",
                  )}
                  type="number"
                  min={1024}
                  max={65535}
                  value={port}
                  onChange={(e) => {
                    setPort(e.target.value);
                    setSaveError(null);
                  }}
                />
              </Field>
              {!portError && (
                <p className="-mt-2 text-[11px] leading-4 text-slate-400">
                  {t("范围 1024-65535（排除 8080）。保存后代理监听立即切换到新端口；若已开启局域网访问，会同步更新防火墙规则。")}</p>
              )}

              {serverConfigured && backend && (
                <div className="rounded-xl border border-slate-200 bg-slate-50/60 px-3 py-2.5 text-[12px] leading-5 text-slate-600">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium text-slate-700">{t("当前后端")}</span>
                    <span className="rounded-md bg-white px-1.5 py-0.5 text-[11px] font-medium text-slate-600 ring-1 ring-inset ring-slate-200">
                      {backendShortLabel(backend.backend)}
                      {backend.cuda_dlls_missing ? ` · ${t("缺少 DLLs")}` : ""}
                    </span>
                    {planQuery.data?.cuda_version && (
                      <span className="text-[11px] text-slate-400">CUDA {planQuery.data.cuda_version}</span>
                    )}
                  </div>
                  {backend.backend === "cpu" && planQuery.data?.has_nvidia && (
                    <div className="mt-1.5 flex items-start gap-1.5 text-amber-700">
                      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      <span>{t("当前 llama-server 是 CPU 版，无法使用独立显卡加速；到设置页可下载 GPU 版（CUDA）。")}</span>
                    </div>
                  )}
                  {backend.backend === "cuda" && backend.cuda_dlls_missing && (
                    <div className="mt-1.5 flex items-start gap-1.5 text-amber-700">
                      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      <span>{t("检测到 CUDA 版 llama-server，但缺少 CUDA 运行库 DLLs（cudart / cublas）。请把 DLLs 压缩包解压到 llama-server.exe 所在目录。")}</span>
                    </div>
                  )}
                </div>
              )}

              <div>
                <div className="mb-1.5 text-[13px] font-medium text-slate-700">{t("llama-server.exe 路径")}</div>
                <div className="flex gap-1.5">
                  <input
                    className={cx(inputClass, "h-8 min-w-0 flex-1 font-mono text-[12px]")}
                    value={serverPath}
                    onChange={(e) => {
                      setServerPath(e.target.value);
                      setTestResult(null);
                      setSaveError(null);
                    }}
                    placeholder={t("例如 D:\\llama.cpp\\llama-server.exe")}
                    spellCheck={false}
                  />
                  <button
                    type="button"
                    onClick={() => void browseServer()}
                    data-tooltip={t("浏览并选择 llama-server.exe")}
                    aria-label={t("浏览并选择 llama-server.exe")}
                    className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 transition hover:border-slate-300 hover:bg-slate-50 active:scale-95"
                  >
                    <FolderOpen className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => void findServer()}
                    disabled={finding}
                    data-tooltip={t("在常见安装位置自动查找 llama-server.exe")}
                    aria-label={t("自动查找 llama-server.exe")}
                    className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 text-[12px] font-medium text-slate-700 transition hover:border-slate-300 hover:bg-slate-50 active:scale-95 disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    {finding ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Radar className="h-3.5 w-3.5" />}
                    {t("自动查找")}</button>
                  <button
                    type="button"
                    onClick={() => void runTest(serverPath)}
                    disabled={testing}
                    data-tooltip={t("运行 llama-server.exe --version 验证路径有效")}
                    aria-label={t("测试 llama-server.exe")}
                    className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 text-[12px] font-medium text-slate-700 transition hover:border-slate-300 hover:bg-slate-50 active:scale-95 disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    {testing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ShieldCheck className="h-3.5 w-3.5" />}
                    {t("测试")}</button>
                </div>
                {!serverConfigured && !serverPath.trim() && (
                  <p className="mt-1.5 text-[11px] leading-4 text-amber-700">
                    {t("还没有 llama-server？到「设置」页可一键打开官方下载页，并查看解压与自动查找步骤。")}</p>
                )}
              </div>

              {foundPaths && foundPaths.length > 0 && (
                <div className="rounded-xl border border-slate-200 bg-slate-50/60 p-1.5">
                  <div className="px-2 pb-1 pt-1 text-[11px] font-medium text-slate-500">
                    {t("找到多个 llama-server，点击选择：")}</div>
                  <div className="app-scroll max-h-28 space-y-1 overflow-y-auto">
                    {foundPaths.map((p) => (
                      <button
                        key={p}
                        type="button"
                        onClick={() => {
                          setServerPath(p);
                          setFoundPaths(null);
                          setTestResult(null);
                          void runTest(p);
                        }}
                        className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left transition hover:bg-indigo-50/70"
                      >
                        <Server className="h-3.5 w-3.5 shrink-0 text-indigo-500" />
                        <span className="min-w-0 flex-1 break-all font-mono text-[11.5px] leading-4 text-slate-700">
                          {p}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {testResult && (
                <div
                  className={cx(
                    "rounded-xl border px-3 py-2",
                    testResult.ok ? "border-emerald-200 bg-emerald-50/70" : "border-amber-200 bg-amber-50/70",
                  )}
                >
                  <div
                    className={cx(
                      "flex items-center gap-1.5 text-[12px] font-medium",
                      testResult.ok ? "text-emerald-700" : "text-amber-700",
                    )}
                  >
                    {testResult.ok ? <CheckCircle2 className="h-3.5 w-3.5" /> : <AlertTriangle className="h-3.5 w-3.5" />}
                    {testResult.ok ? t("校验通过：llama-server --version 正常返回") : t("校验失败")}
                  </div>
                  <pre className="app-scroll mt-1 max-h-20 overflow-auto whitespace-pre-wrap break-all font-mono text-[11px] leading-4 text-slate-600">
                    {testResult.text}
                  </pre>
                </div>
              )}

              {saveError && (
                <p className="break-words rounded-lg bg-rose-50 px-3 py-2 text-[12px] leading-5 text-rose-600">
                  {saveError}
                </p>
              )}
            </div>

            <div className="flex items-center justify-between gap-2 rounded-b-2xl border-t border-slate-100 bg-slate-50/60 px-4 py-3">
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  onOpenSettings();
                }}
                className="inline-flex items-center gap-1 rounded-lg px-1.5 py-1 text-[12px] font-medium text-indigo-600 transition hover:bg-indigo-50 hover:text-indigo-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/40"
              >
                {t("更多设置与下载引导")}</button>
              <div className="flex items-center gap-2">
                <Button variant="ghost" size="sm" onClick={closePanel} disabled={saving}>
                  {t("取消")}</Button>
                <Button
                  variant="primary"
                  size="sm"
                  icon={<Save className="h-3.5 w-3.5" />}
                  loading={saving}
                  disabled={!config || !dirty || Boolean(portError)}
                  onClick={() => void save()}
                >
                  {t("保存并应用")}</Button>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}
