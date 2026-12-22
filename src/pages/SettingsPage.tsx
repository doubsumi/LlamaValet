import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import {
  AlertTriangle,
  CheckCircle2,
  Clock3,
  Database,
  Download,
  FilePlus2,
  FolderOpen,
  FolderPlus,
  Gauge,
  Globe,
  HardDrive,
  Loader2,
  Network,
  Radar,
  RefreshCw,
  RotateCcw,
  Save,
  Server,
  Settings2,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Wifi,
  WifiOff,
  X,
} from "lucide-react";
import { PageHeader } from "../components/PageHeader";
import { DownloadProgressPanel } from "../components/DownloadProgressPanel";
import { latestGroup, useDownloadJobs } from "../lib/useDownloadJobs";
import { CopyAddressRow } from "../components/CopyAddressRow";
import { LanAccessConfirmModal, useLanAccess } from "../components/LanAccess";
import { CopyErrorButton } from "../components/CopyErrorButton";
import { RecommendationCard } from "../components/RecommendationCard";
import { useToast } from "../components/toast";
import { Badge, Button, Card, Field, Modal, Switch, cx, inputClass } from "../components/ui";
import { api, errText, type Config, type OnboardingStatus } from "../lib/api";
import { formatBytes } from "../lib/format";
import {
  approxSizeBytes,
  backendShortLabel,
  detectPlatformOs,
  downloadUrlFor,
  findCatalogModel,
  llamaBundleFor,
} from "../lib/recommendation";
import { savePendingLlamaDownload, type PendingLlamaDownload } from "../lib/llamaDownload";
import { normalizeDirInput } from "../lib/pathInput";
import { usePageLive } from "../lib/usePageLive";
import { t, useI18n } from "../lib/i18n";

function validateDraft(cfg: Config): Record<string, string> {
  const errors: Record<string, string> = {};
  if (!Number.isInteger(cfg.proxy_port) || cfg.proxy_port < 1024 || cfg.proxy_port > 65535) {
    errors.port = t("代理端口需为 1024-65535 之间的整数");
  } else if (cfg.proxy_port === 8080) {
    errors.port = t("8080 是 llama-server 专用端口，请改用其他端口");
  }
  if (!Number.isInteger(cfg.default_ctx_size) || cfg.default_ctx_size < 128 || cfg.default_ctx_size > 4_194_304) {
    errors.ctx = t("上下文长度需为 128-4194304 之间的整数");
  }
  if (!Number.isInteger(cfg.default_n_predict) || cfg.default_n_predict < -1) {
    errors.nPredict = t("需为 -1（不限制）或非负整数");
  }
  if (!Number.isInteger(cfg.default_n_gpu_layers) || cfg.default_n_gpu_layers < -1 || cfg.default_n_gpu_layers > 99_999) {
    errors.layers = t("需为 -1-99999 之间的整数");
  }
  if (!Number.isInteger(cfg.default_start_timeout_sec) || cfg.default_start_timeout_sec < 1 || cfg.default_start_timeout_sec > 3600) {
    errors.startTimeout = t("需为 1-3600 之间的整数（秒）");
  }
  if (!Number.isInteger(cfg.auto_switch_timeout_sec) || cfg.auto_switch_timeout_sec < 1 || cfg.auto_switch_timeout_sec > 3600) {
    errors.switchTimeout = t("需为 1-3600 之间的整数（秒）");
  }
  return errors;
}

export function SettingsPage({
  isActive,
  onboarding,
  onRefreshOnboarding,
  onOpenGuide,
}: {
  isActive: boolean;
  /** Cached M7 onboarding detection (drives the fallback guidance + sample GGUF). */
  onboarding: OnboardingStatus | null;
  onRefreshOnboarding: () => Promise<OnboardingStatus | null>;
  /** Open the onboarding guide modal (re-runs detection first). */
  onOpenGuide: () => void;
}) {
  const { t, lang } = useI18n();
  const toast = useToast();
  const queryClient = useQueryClient();
  const live = usePageLive(isActive);
  const configQuery = useQuery({ queryKey: ["config"], queryFn: api.getConfig, enabled: isActive });
  const dataDirQuery = useQuery({ queryKey: ["dataDir"], queryFn: api.getDataDir, enabled: isActive });
  const recConfigQuery = useQuery({
    queryKey: ["recommendationConfig"],
    queryFn: api.getRecommendationConfigInfo,
    enabled: isActive,
  });
  const proxyQuery = useQuery({
    queryKey: ["proxyStatus"],
    queryFn: api.getProxyStatus,
    enabled: isActive,
    refetchInterval: live ? 2000 : false,
  });
  const modelsQuery = useQuery({ queryKey: ["models"], queryFn: api.listModels, enabled: isActive });
  const variantPlanQuery = useQuery({
    queryKey: ["llamaVariantPlan"],
    queryFn: api.getLlamaVariantPlan,
    enabled: isActive,
  });
  const savedServerPath = configQuery.data?.llama_server_path ?? "";
  const backendQuery = useQuery({
    queryKey: ["llamaBackend", savedServerPath],
    queryFn: () => api.getLlamaServerBackend(savedServerPath),
    enabled: isActive && Boolean(savedServerPath.trim()),
  });
  const lan = useLanAccess(isActive);

  const [draft, setDraft] = useState<Config | null>(null);
  const [saving, setSaving] = useState(false);
  const [newRoot, setNewRoot] = useState("");
  const [rootError, setRootError] = useState("");

  const [finding, setFinding] = useState(false);
  const [foundPaths, setFoundPaths] = useState<string[] | null>(null);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [addingGguf, setAddingGguf] = useState(false);
  const [updatingRecommendation, setUpdatingRecommendation] = useState<
    "auto" | "github" | "gitee" | null
  >(null);
  const [downloadingServer, setDownloadingServer] = useState(false);
  const allJobs = useDownloadJobs();
  const llamaDownloadJobs = latestGroup(allJobs, (j) => j.kind === "llama");

  const [resetConfirmOpen, setResetConfirmOpen] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [deleteLogsOpen, setDeleteLogsOpen] = useState(false);
  const [deletingLogs, setDeletingLogs] = useState(false);

  useEffect(() => {
    const data = configQuery.data;
    if (!data) return;
    setDraft((prev) => {
      if (prev === null) return data;
      // `lan_access_enabled` is toggled outside the save button (set_lan_access manages the
      // firewall rule immediately); keep local edits but sync that flag from the saved config.
      if (prev.lan_access_enabled === data.lan_access_enabled) return prev;
      return { ...prev, lan_access_enabled: data.lan_access_enabled };
    });
  }, [configQuery.data]);

  const saved = configQuery.data;
  const dirty = useMemo(() => {
    if (!draft || !saved) return false;
    return JSON.stringify(draft) !== JSON.stringify(saved);
  }, [draft, saved]);

  const errors = useMemo(() => (draft ? validateDraft(draft) : {}), [draft]);
  const hasErrors = Object.keys(errors).length > 0;
  const onboardingDefaultModel = onboarding
    ? findCatalogModel(onboarding.model_catalog, onboarding.recommendation.default_model)
    : undefined;
  const recConfigInfo = recConfigQuery.data ?? onboarding?.recommendation_config ?? null;
  const recSourceLabel = !recConfigInfo
    ? ""
    : recConfigInfo.source === "bundled"
      ? t("内置默认")
      : recConfigInfo.source === "local"
        ? t("本地缓存")
        : recConfigInfo.source === "github"
          ? "GitHub"
          : recConfigInfo.source === "gitee"
            ? "Gitee"
            : recConfigInfo.source;
  const llamaReleases = recConfigInfo?.llama_downloads ?? onboarding?.llama_downloads ?? null;
  const llamaVariantPlan = variantPlanQuery.data ?? null;
  const llamaBundle = llamaBundleFor(
    llamaReleases,
    detectPlatformOs(),
    lang,
    llamaVariantPlan?.variant ?? onboarding?.llama_variant ?? null,
  );

  const update = (patch: Partial<Config>) => {
    setDraft((prev) => (prev ? { ...prev, ...patch } : prev));
  };

  const downloadServer = async () => {
    const fallbackUrl = llamaReleases?.releases_page ?? onboarding?.llama_cpp_releases_url;
    if (!llamaBundle) {
      if (fallbackUrl) {
        void openGuideLink(
          fallbackUrl,
          t("已在浏览器打开 llama.cpp 发布页：下载 Windows x64 压缩包并解压即可"),
        );
      }
      return;
    }
    if (llamaBundle.legacy) {
      const first = llamaBundle.files[0];
      void openGuideLink(
        first.url,
        t("已在浏览器开始下载 llama-server：{file}", { file: first.fileName }),
      );
      return;
    }
    setDownloadingServer(true);
    try {
      const res = await api.downloadLlamaBundle(llamaBundle.variant, lang);
      const record: PendingLlamaDownload = {
        variant: llamaBundle.variant,
        label: llamaBundle.label,
        fileNames: res.files.map((f) => f.file_name),
        downloadedAt: Date.now(),
      };
      savePendingLlamaDownload(record);
      const suffix = savedServerPath.trim()
        ? t("解压后请点击「自动查找」或「浏览…」选择新的 llama-server.exe 并保存设置。")
        : "";
      if (llamaBundle.hasDlls) {
        toast(
          "success",
          t("已下载 llama-server（{label}）的两个压缩包到下载目录：{files}。请把两个包解压到同一目录（DLLs 运行库与 llama-server.exe 放在一起）。", {
            label: llamaBundle.label,
            files: record.fileNames.join("、"),
          }) + suffix,
        );
      } else {
        toast(
          "success",
          t("已下载 llama-server（{label}）到下载目录：{file}", {
            label: llamaBundle.label,
            file: record.fileNames[0] ?? "",
          }) + suffix,
        );
      }
    } catch (err) {
      toast("error", t("下载 llama-server 失败：{errText}", { errText: errText(err) }));
    } finally {
      setDownloadingServer(false);
    }
  };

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

  const handleFind = async () => {
    setFinding(true);
    setFoundPaths(null);
    try {
      const paths = await api.findLlamaServer();
      if (paths.length === 0) {
        toast("error", t("未找到 llama-server.exe。请点击「浏览…」手动选择 llama.cpp 发行包中的可执行文件。"));
        return;
      }
      if (paths.length === 1) {
        update({ llama_server_path: paths[0] });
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

  const browseServer = async () => {
    try {
      const picked = await openDialog({
        multiple: false,
        directory: false,
        title: t("选择 llama-server.exe"),
        filters: [{ name: t("可执行文件"), extensions: ["exe"] }],
      });
      if (typeof picked === "string") {
        update({ llama_server_path: picked });
        setTestResult(null);
        void runTest(picked);
      }
    } catch (err) {
      toast("error", errText(err));
    }
  };

  // ---- Model recommendation config update (GitHub / Gitee, explicit click only) ----
  const updateRecommendation = async (source?: "github" | "gitee") => {
    setUpdatingRecommendation(source ?? "auto");
    try {
      const info = await api.updateModelRecommendation(source);
      toast(
        "success",
        t("推荐配置已更新：版本 {version}（来源：{source}）", {
          version: info.version,
          source: info.source,
        }),
      );
      void queryClient.invalidateQueries({ queryKey: ["recommendationConfig"] });
      await onRefreshOnboarding();
    } catch (err) {
      toast("error", t("更新推荐配置失败：{errText}", { errText: errText(err) }));
    } finally {
      setUpdatingRecommendation(null);
    }
  };

  const addRoot = (raw: string) => {
    if (!draft) return;
    const root = normalizeDirInput(raw);
    if (!root) {
      setRootError(t("请输入有效的目录路径（如 D:\\Models 或 \\\\server\\share）；网址、文件或相对路径不受支持"));
      return;
    }
    setRootError("");
    if (draft.model_scan_roots.some((r) => r.toLowerCase() === root.toLowerCase())) {
      toast("info", t("该目录已在扫描根目录列表中"));
      return;
    }
    update({ model_scan_roots: [...draft.model_scan_roots, root] });
    setNewRoot("");
  };

  const browseRoot = async () => {
    try {
      const picked = await openDialog({
        multiple: false,
        directory: true,
        title: t("选择模型扫描根目录"),
      });
      if (typeof picked === "string") addRoot(picked);
    } catch (err) {
      toast("error", errText(err));
    }
  };

  const removeRoot = (idx: number) => {
    if (!draft) return;
    update({ model_scan_roots: draft.model_scan_roots.filter((_, i) => i !== idx) });
  };

  const save = async () => {
    if (!draft || hasErrors) return;
    setSaving(true);
    try {
      const result = await api.setConfig(draft);
      setDraft(result);
      queryClient.setQueryData(["config"], result);
      void queryClient.invalidateQueries({ queryKey: ["proxyStatus"] });
      void queryClient.invalidateQueries({ queryKey: ["lanStatus"] });
      toast("success", t("设置已保存"));
    } catch (err) {
      toast("error", errText(err));
    } finally {
      setSaving(false);
    }
  };

  const handleResetStats = async () => {
    setResetting(true);
    try {
      const fresh = await api.resetStats();
      queryClient.setQueryData(["stats"], fresh);
      toast("success", t("统计数据已重置"));
      setResetConfirmOpen(false);
    } catch (err) {
      toast("error", errText(err));
    } finally {
      setResetting(false);
    }
  };

  const openLogs = async () => {
    try {
      const dir = await api.openLogsDir();
      toast("info", t("日志目录：{dir}", { dir: dir }));
    } catch (err) {
      toast("error", errText(err));
    }
  };

  const handleDeleteLogs = async () => {
    setDeletingLogs(true);
    try {
      const result = await api.deleteLogs();
      if (result.deleted > 0 && result.failed === 0) {
        toast("success", t("已删除 {count} 个日志文件", { count: result.deleted }));
      } else if (result.deleted > 0) {
        toast("info", t("已删除 {count} 个日志文件，{failed} 个正在使用未能删除", { count: result.deleted, failed: result.failed }));
      } else if (result.failed > 0) {
        toast("error", t("日志文件正在使用，未能删除"));
      } else {
        toast("info", t("没有可删除的日志文件"));
      }
      setDeleteLogsOpen(false);
    } catch (err) {
      toast("error", t("删除日志失败：{errText}", { errText: errText(err) }));
    } finally {
      setDeletingLogs(false);
    }
  };

  // ---- M7 guidance fallback helpers ----
  const openGuideLink = async (url: string, message: string) => {
    try {
      await api.openExternalUrl(url);
      toast("info", message);
    } catch (err) {
      toast("error", errText(err));
    }
  };

  const addGgufFile = async () => {
    try {
      const picked = await openDialog({
        multiple: false,
        directory: false,
        title: t("选择 GGUF 模型文件"),
        filters: [{ name: t("GGUF 模型"), extensions: ["gguf"] }],
      });
      if (typeof picked !== "string") return;
      setAddingGguf(true);
      const result = await api.addModelFile(picked);
      if (result.already_exists) {
        toast("info", t("该模型已在列表中：「{name}」", { name: result.entry.name }));
      } else {
        toast("success", t("已登记模型「{name}」，可到「模型」页查看", { name: result.entry.name }));
      }
      void queryClient.invalidateQueries({ queryKey: ["models"] });
      void onRefreshOnboarding();
    } catch (err) {
      toast("error", t("添加模型失败：{errText}", { errText: errText(err) }));
    } finally {
      setAddingGguf(false);
    }
  };

  if (!draft) {
    return (
      <div>
        <PageHeader title={t("设置")} />
        <Card className="px-6 py-10 text-center text-[13px] text-slate-400">{t("正在读取配置…")}</Card>
      </div>
    );
  }

  return (
    <div>
      <PageHeader
        title={t("设置")}
        description={t("所有更改在点击「保存更改」后写入 %APPDATA%\llama-valet\config.json。")}
        actions={
          <>
            {dirty && <Badge tone="amber">{t("有未保存的更改")}</Badge>}
            <Button
              variant="ghost"
              icon={<RotateCcw className="h-4 w-4" />}
              disabled={!dirty || saving}
              onClick={() => {
                if (saved) setDraft(saved);
              }}
            >
              {t("撤销")}
            </Button>
            <Button
              variant="primary"
              icon={<Save className="h-4 w-4" />}
              loading={saving}
              disabled={!dirty || hasErrors}
              onClick={save}
            >
              {t("保存更改")}
            </Button>
          </>
        }
      />

      <div className="space-y-5">
        {/* ------------------------------------------------------------ */}
        <Section
          icon={<Server className="h-[18px] w-[18px]" />}
          title="llama-server"
          desc={t("llama.cpp 的可执行文件路径。启动模型、自动切换与版本校验都依赖它。")}
        >
          {!draft.llama_server_path.trim() && (
            <div className="mb-5 rounded-xl border border-indigo-200/70 bg-indigo-50/40 px-4 py-3.5">
              <div className="flex items-start gap-2.5">
                <Sparkles className="mt-0.5 h-4 w-4 shrink-0 text-indigo-500" />
                <div className="min-w-0 flex-1">
                  <div className="text-[12.5px] font-semibold text-slate-800">
                    {t("还没有 llama-server？按 3 步完成配置")}</div>
                  <ol className="mt-1.5 space-y-1 text-[11.5px] leading-5 text-slate-600">
                    <li>
                      {t("① 点击「下载 llama-server」直接下载适配当前系统、界面语言与显卡的压缩包到系统下载目录（{variant}）", {
                        variant: llamaBundle?.label || "CPU",
                      })}</li>
                    <li>
                      {llamaBundle?.hasDlls ? (
                        t("② 把主包与 DLLs 运行库包都解压到同一目录（如 D:\\llama.cpp），确认里面有 llama-server.exe 且 DLLs 与它在同一级")
                      ) : (
                        <>
                          {t("② 解压到任意目录（如")}{" "}<span className="font-mono text-[11px]">D:\llama.cpp</span>{t("），确认里面有")}{" "}<span className="font-mono text-[11px]">llama-server.exe</span>
                        </>
                      )}
                    </li>
                    <li>{t("③ 回到这里点击「自动查找」或「浏览…」选择该文件，点「测试」确认版本正常后保存设置")}</li>
                  </ol>
                  <div className="mt-2.5 flex flex-wrap items-center gap-2">
                    <Button
                      variant="primary"
                      size="sm"
                      icon={downloadingServer ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
                      loading={downloadingServer}
                      data-tooltip={t("点击后直接下载适配当前系统与显卡的 llama-server 压缩包到系统下载目录")}
                      onClick={() => void downloadServer()}
                    >
                      {llamaBundle && llamaBundle.label
                        ? t("下载 llama-server（{label}）", { label: llamaBundle.label })
                        : t("下载 llama-server")}</Button>
                    <Button
                      variant="secondary"
                      size="sm"
                      icon={<Radar className="h-3.5 w-3.5" />}
                      loading={finding}
                      onClick={() => void handleFind()}
                    >
                      {t("自动查找并填入")}</Button>
                  </div>
                </div>
              </div>
            </div>
          )}

          {downloadingServer && llamaDownloadJobs.length > 0 && (
            <DownloadProgressPanel jobs={llamaDownloadJobs} className="mb-4" />
          )}

          {savedServerPath.trim() && backendQuery.data && (
            <div className="mb-4 rounded-xl border border-slate-200 bg-slate-50/60 px-4 py-3 text-[12px] leading-5 text-slate-600">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium text-slate-700">{t("当前后端")}</span>
                <span className="rounded-md bg-white px-1.5 py-0.5 text-[11px] font-medium text-slate-600 ring-1 ring-inset ring-slate-200">
                  {backendShortLabel(backendQuery.data.backend)}
                  {backendQuery.data.cuda_dlls_missing ? ` · ${t("缺少 DLLs")}` : ""}
                </span>
                {llamaVariantPlan?.cuda_version && (
                  <span className="text-[11px] text-slate-400">CUDA {llamaVariantPlan.cuda_version}</span>
                )}
              </div>
              {backendQuery.data.backend === "cpu" && llamaVariantPlan?.has_nvidia && llamaBundle && !llamaBundle.legacy && (
                <div className="mt-2 flex items-start gap-2 text-amber-800">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <div className="min-w-0 flex-1">
                    <div>
                      {t("当前 llama-server 是 CPU 版，无法使用独立显卡加速。建议下载 GPU 版（{label}）并替换路径。", {
                        label: llamaBundle.label,
                      })}
                    </div>
                    {llamaBundle.hasDlls && (
                      <div className="mt-0.5 text-[11.5px] text-amber-700">
                        {t("会同时下载主包与 DLLs 运行库包，请把两个包解压到同一目录，并让 DLLs 与 llama-server.exe 放在一起。")}
                      </div>
                    )}
                    <div className="mt-2">
                      <Button
                        variant="secondary"
                        size="sm"
                        icon={<Download className="h-3.5 w-3.5" />}
                        loading={downloadingServer}
                        onClick={() => void downloadServer()}
                      >
                        {t("下载 GPU 版（{label}）", { label: llamaBundle.label })}
                      </Button>
                    </div>
                  </div>
                </div>
              )}
              {backendQuery.data.backend === "cuda" && backendQuery.data.cuda_dlls_missing && llamaBundle && !llamaBundle.legacy && (
                <div className="mt-2 flex items-start gap-2 text-amber-800">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <div className="min-w-0 flex-1">
                    <div>
                      {t("检测到 CUDA 版 llama-server，但缺少 CUDA 运行库 DLLs（cudart / cublas）。请把 DLLs 压缩包解压到 llama-server.exe 所在目录。")}
                    </div>
                    <div className="mt-2">
                      <Button
                        variant="secondary"
                        size="sm"
                        icon={<Download className="h-3.5 w-3.5" />}
                        loading={downloadingServer}
                        onClick={() => void downloadServer()}
                      >
                        {t("下载 DLLs 包（{label}）", { label: llamaBundle.label })}
                      </Button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          <Field
            label={t("llama-server.exe 路径")}
            hint={t("可点击「自动查找」在常见安装位置（PATH、Program Files、LOCALAPPDATA、用户目录及各磁盘顶层的 llama* 目录）搜索并校验。")}
          >
            <div className="flex flex-wrap gap-2">
              <input
                className={cx(inputClass, "min-w-[280px] flex-1 font-mono text-[12.5px]")}
                value={draft.llama_server_path}
                onChange={(e) => {
                  update({ llama_server_path: e.target.value });
                  setTestResult(null);
                }}
                placeholder={t("例如 D:\\llama.cpp\\llama-server.exe（留空 = 未配置）")}
                spellCheck={false}
              />
              <Button variant="secondary" icon={<FolderOpen className="h-4 w-4" />} onClick={browseServer}>
                {t("浏览…")}</Button>
              <Button variant="secondary" icon={<Radar className="h-4 w-4" />} loading={finding} onClick={handleFind}>
                {t("自动查找")}</Button>
              <Button
                variant="secondary"
                icon={<ShieldCheck className="h-4 w-4" />}
                loading={testing}
                onClick={() => void runTest(draft.llama_server_path)}
              >
                {t("测试")}</Button>
            </div>
          </Field>

          {testResult && (
            <div
              className={cx(
                "mt-3 rounded-xl border px-4 py-3",
                testResult.ok ? "border-emerald-200 bg-emerald-50/70" : "border-amber-200 bg-amber-50/70",
              )}
            >
              <div
                className={cx(
                  "flex items-center gap-1.5 text-[12.5px] font-medium",
                  testResult.ok ? "text-emerald-700" : "text-amber-700",
                )}
              >
                {testResult.ok ? <CheckCircle2 className="h-4 w-4" /> : <AlertTriangle className="h-4 w-4" />}
                {testResult.ok ? t("校验通过：llama-server --version 正常返回") : t("校验失败")}
              </div>
              <pre className="app-scroll mt-2 max-h-32 overflow-auto whitespace-pre-wrap break-all font-mono text-[11.5px] leading-5 text-slate-600">
                {testResult.text}
              </pre>
              {!testResult.ok && (
                <CopyErrorButton
                  className="mt-2"
                  title={t("llama-server 校验失败")}
                  message={testResult.text}
                  extra={{ "llama-server 路径": draft.llama_server_path || "(empty)" }}
                />
              )}
            </div>
          )}
        </Section>

        {/* ------------------------------------------------------------ */}
        <Section
          icon={<HardDrive className="h-[18px] w-[18px]" />}
          title={t("模型扫描根目录")}
          desc={t("扫描时只遍历这些目录；会自动跳过 node_modules、.git、Windows、Program Files 等无关目录。")}
        >
          <div className="space-y-2">
            {draft.model_scan_roots.length === 0 && (
              <div className="rounded-xl border border-indigo-200/70 bg-indigo-50/40 px-4 py-3.5">
                <div className="flex items-start gap-2.5">
                  <Sparkles className="mt-0.5 h-4 w-4 shrink-0 text-indigo-500" />
                  <div className="min-w-0 flex-1">
                    <div className="text-[12.5px] font-semibold text-slate-800">
                      {t("还没有模型文件？按 3 步添加第一个 GGUF")}</div>
                    <ol className="mt-1.5 space-y-1 text-[11.5px] leading-5 text-slate-600">
                      <li>
                        {t("① 下载一个 GGUF 模型文件{p}", { p: onboarding ? t("（下方已根据你的电脑配置给出推荐）") : t("（首次检测完成后会给出推荐）") })}      </li>
                      <li>
                        {t("② 把下载好的")}{" "}<span className="font-mono text-[11px]">.gguf</span> {t("文件放到任意目录（如")}{" "}<span className="font-mono text-[11px]">D:\Models</span>）
                      </li>
                      <li>{t("③ 回到这里点「浏览目录…」或输入目录路径并「添加」，保存后到「模型」页扫描即可开始使用")}</li>
                    </ol>

                    {onboarding && (
                      <RecommendationCard
                        status={onboarding}
                        onOpenUrl={(url, message) => void openGuideLink(url, message)}
                        onUpdateConfig={() => void updateRecommendation()}
                        updatingConfig={updatingRecommendation !== null}
                        className="mt-2.5"
                      />
                    )}

                    <div className="mt-2.5 flex flex-wrap items-center gap-2">
                      {onboarding &&
                        onboarding.recommendation.status === "ok" &&
                        onboardingDefaultModel && (
                          <Button
                            variant="primary"
                            size="sm"
                            icon={<Download className="h-3.5 w-3.5" />}
                            data-tooltip={t("点击后由默认浏览器直接下载 GGUF 文件（约 {formatBytes}）", {
                              formatBytes: formatBytes(approxSizeBytes(onboardingDefaultModel)),
                            })}
                            onClick={() =>
                              void openGuideLink(
                                downloadUrlFor(onboardingDefaultModel, lang),
                                t("已在浏览器开始下载 {name}（约 {formatBytes}）", {
                                  name: onboardingDefaultModel.display_name,
                                  formatBytes: formatBytes(approxSizeBytes(onboardingDefaultModel)),
                                }),
                              )
                            }
                          >
                            {t("下载推荐 GGUF")}</Button>
                        )}
                      <Button
                        variant="secondary"
                        size="sm"
                        icon={addingGguf ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FilePlus2 className="h-3.5 w-3.5" />}
                        disabled={addingGguf}
                        data-tooltip={t("已下载 .gguf 文件？直接选择它登记到模型库（无需先加扫描目录）")}
                        onClick={() => void addGgufFile()}
                      >
                        {t("添加 GGUF 文件…")}</Button>
                    </div>
                    <p className="mt-2 text-[11px] leading-4 text-slate-400">
                      {t("也可以到「模型」页手动添加或扫描；扫描根目录用于以后自动发现新模型。")}</p>
                  </div>
                </div>
              </div>
            )}
            {draft.model_scan_roots.map((root, idx) => (
              <div
                key={`${root}-${idx}`}
                className="group flex items-center gap-2.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 transition hover:border-slate-300"
              >
                <FolderOpen className="h-4 w-4 shrink-0 text-indigo-500" />
                <span className="min-w-0 flex-1 truncate font-mono text-[12.5px] text-slate-700" data-tooltip={root}>
                  {root}
                </span>
                <button
                  type="button"
                  onClick={() => removeRoot(idx)}
                  data-tooltip={t("移除该目录")}
                  aria-label={t("移除该目录")}
                  className="rounded-lg p-1.5 text-slate-400 transition hover:bg-rose-50 hover:text-rose-600"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            ))}
          </div>

          <div className="mt-3 flex flex-wrap gap-2">
            <input
              className={cx(
                inputClass,
                "min-w-[240px] flex-1 font-mono text-[12.5px]",
                rootError && "border-rose-300 focus:border-rose-400 focus:ring-rose-500/20",
              )}
              value={newRoot}
              onChange={(e) => {
                setNewRoot(e.target.value);
                if (rootError) setRootError("");
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" && newRoot.trim()) addRoot(newRoot);
              }}
              placeholder={t("输入目录路径，例如 D:\\Models 或 E:\\LLM")}
              spellCheck={false}
            />
            <Button variant="secondary" icon={<FolderPlus className="h-4 w-4" />} disabled={!newRoot.trim()} onClick={() => addRoot(newRoot)}>
              {t("添加")}</Button>
            <Button variant="secondary" icon={<FolderOpen className="h-4 w-4" />} onClick={browseRoot}>
              {t("浏览目录…")}</Button>
          </div>
          {rootError && (
            <p className="mt-2 flex items-center gap-1.5 text-[11.5px] leading-4 text-rose-600">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              {rootError}
            </p>
          )}
        </Section>

        {/* ------------------------------------------------------------ */}
        <Section
          icon={<Sparkles className="h-[18px] w-[18px]" />}
          title={t("模型推荐配置")}
          desc={t("决定新手引导与推荐弹窗中的模型清单、显存/内存分档与降档规则。更新只会在你点击按钮时联网，从 GitHub 或已配置的 Gitee 镜像获取最新配置文件。")}
          action={
            <Button
              variant="secondary"
              size="sm"
              icon={<Sparkles className="h-3.5 w-3.5" />}
              onClick={onOpenGuide}
              data-tooltip={t("重新检测环境并打开新手引导窗口")}
            >
              {t("打开引导窗口")}
            </Button>
          }
        >
          <div className="rounded-xl border border-slate-200 bg-slate-50/60 px-4 py-3.5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0">
                {recConfigInfo ? (
                  <p className="text-[12.5px] leading-5 text-slate-700">
                    {t("版本 {version} · 更新于 {updated_at} · 共 {model_count} 个模型 · 来源：{source}", {
                      version: recConfigInfo.version,
                      updated_at: recConfigInfo.updated_at,
                      model_count: recConfigInfo.model_count,
                      source: recSourceLabel,
                    })}
                  </p>
                ) : (
                  <p className="text-[12.5px] leading-5 text-slate-500">{t("正在读取推荐配置信息…")}</p>
                )}
                <p className="mt-1 text-[11px] leading-4 text-slate-500">
                  {t("配置文件保存在 %APPDATA%\\llama-valet\\model-recommendation.json；更新失败时保留当前配置。")}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  variant="secondary"
                  size="sm"
                  icon={<RefreshCw className="h-3.5 w-3.5" />}
                  loading={updatingRecommendation === "github"}
                  disabled={updatingRecommendation !== null || !isActive}
                  data-tooltip={recConfigInfo?.github_url ?? t("从 GitHub 获取最新推荐配置")}
                  onClick={() => void updateRecommendation("github")}
                >
                  {t("从 GitHub 更新")}</Button>
                {recConfigInfo?.gitee_url && (
                  <Button
                    variant="secondary"
                    size="sm"
                    icon={<RefreshCw className="h-3.5 w-3.5" />}
                    loading={updatingRecommendation === "gitee"}
                    disabled={updatingRecommendation !== null || !isActive}
                    data-tooltip={recConfigInfo.gitee_url}
                    onClick={() => void updateRecommendation("gitee")}
                  >
                    {t("从 Gitee 更新")}</Button>
                )}
              </div>
            </div>
          </div>
        </Section>

        {/* ------------------------------------------------------------ */}
        <Section
          icon={<Network className="h-[18px] w-[18px]" />}
          title={t("代理端口")}
          desc={t("Agent 客户端连接 LlamaValet 的入口端口（OpenAI 兼容）。llama-server 本身固定监听 127.0.0.1:8080，不对外暴露。")}
        >
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t("代理端口 (proxy_port)")} error={errors.port}>
              <input
                className={cx(inputClass, "font-mono tabular-nums", errors.port && "border-rose-300 focus:border-rose-400 focus:ring-rose-500/20")}
                type="number"
                min={1024}
                max={65535}
                value={draft.proxy_port}
                onChange={(e) => update({ proxy_port: e.target.value === "" ? 0 : Number(e.target.value) })}
              />
            </Field>
            <div className="rounded-xl border border-slate-200 bg-slate-50/70 px-4 py-3 text-[12px] leading-5">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium text-slate-700">{t("代理服务状态")}</span>
                {proxyQuery.data?.running ? (
                  <Badge tone="emerald">
                    <span className="mr-1 inline-block h-1.5 w-1.5 rounded-full bg-emerald-500" />
                    {t("运行中")}</Badge>
                ) : proxyQuery.data ? (
                  <Badge tone="rose">{t("未监听")}</Badge>
                ) : (
                  <Badge tone="slate">{t("查询中…")}</Badge>
                )}
              </div>
              <div className="mt-2 space-y-1 text-[11.5px] text-slate-500">
                <div className="flex items-center justify-between">
                  <span>{t("实际监听端口")}</span>
                  <span className="font-mono tabular-nums text-slate-800">
                    {proxyQuery.data?.bound_port != null ? proxyQuery.data.bound_port : "—"}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span>{t("在途请求数")}</span>
                  <span className="font-mono tabular-nums text-slate-800">{proxyQuery.data?.in_flight ?? 0}</span>
                </div>
                <div className="flex items-center justify-between">
                  <span>{t("可扫描模型数")}</span>
                  <span className="font-mono tabular-nums text-slate-800">{modelsQuery.data?.length ?? 0}</span>
                </div>
              </div>
              {proxyQuery.data?.error && (
                <p className="mt-2 break-words rounded-lg bg-rose-50 px-2.5 py-1.5 text-[11.5px] leading-4 text-rose-600">
                  {proxyQuery.data.error}
                </p>
              )}
            </div>
          </div>

          <div className="mt-4 rounded-xl border border-slate-200 bg-slate-50/50 p-4">
            <div className="text-[12.5px] font-medium text-slate-700">{t("Agent 接入地址")}</div>
            <p className="mt-1 text-[11.5px] leading-5 text-slate-500">
              {t("在支持 OpenAI 兼容接口的 Agent 中填写下方 Base URL（API Key 可留空或任意填写）。模型列表会返回全部已登记模型； 在请求的")}<span className="font-mono">model</span> {t("字段选择任一模型即可自动切换，无需重启应用。")}</p>
            <div className="mt-3 grid gap-2.5">
              <CopyAddressRow
                label="OpenAI Base URL"
                value={proxyQuery.data?.local_base_url ?? `http://127.0.0.1:${draft.proxy_port}/v1`}
              />
              <CopyAddressRow
                label={t("Agent 配置发现")}
                value={proxyQuery.data?.agent_config_url ?? `http://127.0.0.1:${draft.proxy_port}/api/agent/config`}
              />
            </div>
            {proxyQuery.data && !proxyQuery.data.running && !proxyQuery.data.error && (
              <p className="mt-2 text-[11.5px] leading-4 text-amber-600">
                {t("代理端口 {configured_port}尚未绑定，保存设置后会自动尝试重新监听。", { configured_port: proxyQuery.data.configured_port })}</p>
            )}
          </div>
        </Section>

        {/* ------------------------------------------------------------ */}
        <Section
          icon={<Globe className="h-[18px] w-[18px]" />}
          title={t("局域网访问")}
          desc={t("允许同一局域网内的其他设备通过代理端口调用模型。开启 / 关闭或修改端口会创建、更新或移除 Windows 防火墙入站规则：本次运行首次操作会请求一次管理员授权（UAC），之后自动复用该授权，退出应用后失效。")}
        >
          <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-slate-200 bg-slate-50/60 px-4 py-3.5">
            <div className="min-w-0">
              <div className="flex items-center gap-2 text-[13px] font-medium text-slate-700">
                {lan.enabled ? (
                  <Wifi className="h-4 w-4 shrink-0 text-emerald-500" />
                ) : (
                  <WifiOff className="h-4 w-4 shrink-0 text-slate-400" />
                )}
                {t("允许局域网设备访问代理端口")}</div>
              <p className="mt-1 text-[11.5px] leading-5 text-slate-500">
                {t("防火墙规则")}{" "}<span className="font-mono text-slate-700">
                  {lan.status?.firewall_rule_name ?? draft.firewall_rule_name}
                </span>{" "}{t("· 入站 TCP · 端口")}{" "}<span className="font-mono text-slate-700">
                  {saved?.proxy_port ?? draft.proxy_port}
                </span>{" "}{t("· 仅专用网络（Private）· 无 API Key 保护")}</p>
              <p className="mt-1 flex items-center gap-1.5 text-[11.5px] leading-5 text-slate-500">
                <ShieldCheck
                  className={cx(
                    "h-3.5 w-3.5 shrink-0",
                    lan.status?.elevated_session_active ? "text-emerald-500" : "text-slate-400",
                  )}
                />
                {lan.status?.elevated_session_active
                  ? t("管理员授权：本次运行有效，后续开关 / 改端口 / 修复规则无需再次确认 UAC")
                  : t("管理员授权：本次运行首次防火墙操作时请求一次 UAC，之后自动复用")}
              </p>
            </div>
            <div className="flex items-center gap-2.5">
              {lan.pending && <Loader2 className="h-4 w-4 animate-spin text-indigo-500" />}
              <Switch
                checked={lan.enabled}
                disabled={lan.pending || !lan.status}
                onChange={(next) => (next ? lan.requestEnable() : lan.disable())}
                label={t("允许局域网设备访问代理端口")}
              />
            </div>
          </div>

          {lan.enabled && (
            <div
              role="alert"
              className="mt-3 flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-[12.5px] leading-5 text-amber-800"
            >
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
              <span>
                {t("局域网访问已开启（无 API Key 保护），仅建议在可信网络使用。局域网内任何能访问本机端口的设备都可以直接调用全部模型。")}</span>
            </div>
          )}

          {lan.enabled && lan.status && !lan.status.rule_ok && (
            <div className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50/70 px-4 py-3 text-[12.5px] leading-5 text-rose-700">
              <span>
                {t("防火墙规则{p}，局域网设备可能无法连接到代理端口 {p1}。", { p: lan.status.firewall_rule.exists ? t("已存在但端口 / 协议 / 网络配置文件不匹配") : t("不存在"), p1: saved?.proxy_port ?? draft.proxy_port })}      </span>
              <Button
                variant="danger-soft"
                size="sm"
                loading={lan.pending}
                onClick={() => lan.fixRule()}
              >
                {t("修复防火墙规则")}</Button>
            </div>
          )}

          <div className="mt-3 grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
            <LanInfoTile
              label={t("访问状态")}
              value={lan.status ? (lan.status.enabled ? t("已开启") : t("未开启")) : t("查询中…")}
              tone={lan.status?.enabled ? "amber" : "slate"}
              hint={t("config.json 的 lan_access_enabled；开启后代理接受非 127.0.0.1 来源的请求")}
            />
            <LanInfoTile
              label={t("局域网地址")}
              value={lan.status?.lan_ip ?? t("未检测到")}
              hint={t("本机在当前网络中的 IPv4 地址（用于局域网 Agent 连接）")}
            />
            <LanInfoTile
              label={t("防火墙规则")}
              value={
                !lan.status
                  ? t("查询中…")
                  : lan.status.rule_ok
                    ? t("正常 · TCP {p}", { p: lan.status.firewall_rule.local_port ?? "" })
                    : lan.status.firewall_rule.exists
                      ? t("存在但未通过校验")
                      : t("不存在")
              }
              tone={!lan.status ? "slate" : lan.status.rule_ok ? "emerald" : "slate"}
              hint={t("Get-NetFirewallRule 查询结果（后端缓存 20 秒）")}
            />
            <LanInfoTile
              label={t("安全提示")}
              value={t("无 API Key")}
              tone={lan.enabled ? "rose" : "emerald"}
              hint={t("v2 预留 API Key 中间件，详见 docs/modules/security/README.md")}
            />
          </div>

          <div className="mt-3 rounded-xl border border-slate-200 bg-slate-50/50 p-4">
            <div className="text-[12.5px] font-medium text-slate-700">{t("局域网 Agent 接入地址")}</div>
            <p className="mt-1 text-[11.5px] leading-5 text-slate-500">
              {t("局域网设备上支持 OpenAI 兼容接口的 Agent 可填写下方地址（API Key 留空或任意填写）。{p}", { p: !lan.enabled ? t(" 开启局域网访问后才会显示可用地址。") : "" })}   </p>
            {lan.status?.lan_base_url && lan.status?.lan_agent_config_url ? (
              <div className="mt-3 grid gap-2.5">
                <CopyAddressRow label={t("局域网 Base URL")} value={lan.status.lan_base_url} />
                <CopyAddressRow label={t("局域网配置发现")} value={lan.status.lan_agent_config_url} />
              </div>
            ) : (
              <div className="mt-3 rounded-lg border border-dashed border-slate-200 bg-white px-3.5 py-2.5 text-[12px] text-slate-400">
                {lan.enabled && !lan.status?.lan_ip
                  ? t("尚未检测到局域网 IP（请确认已连接网络）")
                  : t("局域网访问未开启")}
              </div>
            )}
          </div>
        </Section>

        {/* ------------------------------------------------------------ */}
        <Section
          icon={<SlidersHorizontal className="h-[18px] w-[18px]" />}
          title={t("默认启动参数")}
          desc={t("新登记模型时的默认参数，以及手动启动与代理自动切换时的超时设置。单个模型可在「编辑参数」中覆盖。")}
        >
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <Field
              label={t("默认上下文长度 ctx_size")}
              error={errors.ctx}
              hint={t("新登记模型默认启用自动上下文；该值仅在自动模式关闭或无法估算时作为回退（建议至少 32768 以适配主流 Agent）")}
            >
              <input
                className={cx(inputClass, "font-mono tabular-nums", errors.ctx && "border-rose-300")}
                type="number"
                value={draft.default_ctx_size}
                onChange={(e) => update({ default_ctx_size: e.target.value === "" ? 0 : Number(e.target.value) })}
              />
            </Field>
            <Field label={t("默认 n_predict")} hint={t("-1 表示不限制生成长度")} error={errors.nPredict}>
              <input
                className={cx(inputClass, "font-mono tabular-nums", errors.nPredict && "border-rose-300")}
                type="number"
                value={draft.default_n_predict}
                onChange={(e) => update({ default_n_predict: e.target.value === "" ? 0 : Number(e.target.value) })}
              />
            </Field>
            <Field label={t("默认 GPU 层数 n_gpu_layers")} hint={t("999 = 尽可能全部卸载到 GPU")} error={errors.layers}>
              <input
                className={cx(inputClass, "font-mono tabular-nums", errors.layers && "border-rose-300")}
                type="number"
                value={draft.default_n_gpu_layers}
                onChange={(e) => update({ default_n_gpu_layers: e.target.value === "" ? 0 : Number(e.target.value) })}
              />
            </Field>
            <Field label={t("启动超时（秒）")} hint={t("llama-server 启动后等待 /health 就绪的最长时间")} error={errors.startTimeout}>
              <input
                className={cx(inputClass, "font-mono tabular-nums", errors.startTimeout && "border-rose-300")}
                type="number"
                min={1}
                max={3600}
                value={draft.default_start_timeout_sec}
                onChange={(e) => update({ default_start_timeout_sec: e.target.value === "" ? 0 : Number(e.target.value) })}
              />
            </Field>
            <Field label={t("自动切换超时（秒）")} hint={t("代理切换模型时等待旧实例停止、新实例就绪的最长时间")} error={errors.switchTimeout}>
              <input
                className={cx(inputClass, "font-mono tabular-nums", errors.switchTimeout && "border-rose-300")}
                type="number"
                min={1}
                max={3600}
                value={draft.auto_switch_timeout_sec}
                onChange={(e) => update({ auto_switch_timeout_sec: e.target.value === "" ? 0 : Number(e.target.value) })}
              />
            </Field>
            <div className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50/60 px-4 py-3">
              <div className="min-w-0">
                <div className="text-[13px] font-medium text-slate-700">{t("切换时排队等待")}</div>
                <div className="mt-0.5 text-[11.5px] leading-4 text-slate-500">
                  {t("queue_on_switch：等待在途请求结束后再切换；关闭则立即中断")}</div>
              </div>
              <Switch
                checked={draft.queue_on_switch}
                onChange={(v) => update({ queue_on_switch: v })}
                label={t("切换时排队等待")}
              />
            </div>
          </div>
        </Section>

        {/* ------------------------------------------------------------ */}
        <Section
          icon={<Database className="h-[18px] w-[18px]" />}
          title={t("数据与统计")}
          desc={t("配置、模型登记、统计数据与日志均保存在本机数据目录中，不依赖数据库。")}
        >
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50/70 px-4 py-3">
              <div className="min-w-0">
                <div className="text-[12px] font-medium text-slate-600">{t("数据目录")}</div>
                <div className="mt-1 truncate font-mono text-[12px] text-slate-800" data-tooltip={dataDirQuery.data ?? ""}>
                  {dataDirQuery.data ?? "…"}
                </div>
                <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[11px] leading-4 text-slate-500">
                  <li className="flex items-center gap-1.5">
                    <Settings2 className="h-3.5 w-3.5 text-slate-400" /> {t("config.json — 用户设置")}</li>
                  <li className="flex items-center gap-1.5">
                    <Gauge className="h-3.5 w-3.5 text-slate-400" /> {t("models.json — 模型登记与默认参数")}</li>
                </ul>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50/70 px-4 py-3">
              <div className="min-w-0">
                <div className="text-[12px] font-medium text-slate-600">{t("日志文件")}</div>
                <div className="mt-1 flex items-center gap-1.5 text-[11.5px] leading-4 text-slate-500">
                  <Database className="h-3.5 w-3.5 text-slate-400" /> {t("logs\\ — 每次启动一个 llama-server 日志")}</div>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button variant="secondary" icon={<FolderOpen className="h-4 w-4" />} onClick={openLogs}>
                  {t("打开日志目录")}</Button>
                <Button
                  variant="danger-soft"
                  icon={<Trash2 className="h-4 w-4" />}
                  onClick={() => setDeleteLogsOpen(true)}
                >
                  {t("删除日志")}</Button>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50/70 px-4 py-3">
              <div className="min-w-0">
                <div className="text-[12px] font-medium text-slate-600">{t("token 统计数据")}</div>
                <div className="mt-1 flex items-center gap-1.5 text-[11.5px] leading-4 text-slate-500">
                  <Clock3 className="h-3.5 w-3.5 text-slate-400" /> {t("stats.json — 跨重启累加的 token 统计")}</div>
              </div>
              <Button
                variant="danger-soft"
                icon={<RotateCcw className="h-4 w-4" />}
                onClick={() => setResetConfirmOpen(true)}
              >
                {t("重置统计")}</Button>
            </div>
          </div>
        </Section>
      </div>

      {/* Found multiple servers */}
      <Modal
        open={foundPaths !== null}
        onClose={() => setFoundPaths(null)}
        title={t("找到多个 llama-server")}
        subtitle={t("请选择要使用的那个（均可通过 --version 校验）。")}
        icon={<Radar className="h-[18px] w-[18px]" />}
        size="md"
      >
        <div className="space-y-2">
          {(foundPaths ?? []).map((p) => (
            <button
              key={p}
              type="button"
              onClick={() => {
                update({ llama_server_path: p });
                setFoundPaths(null);
                toast("success", t("已选择：{p}", { p: p }));
                void runTest(p);
              }}
              className="flex w-full items-center gap-3 rounded-xl border border-slate-200 px-4 py-3 text-left transition hover:border-indigo-300 hover:bg-indigo-50/50"
            >
              <Server className="h-4 w-4 shrink-0 text-indigo-500" />
              <span className="min-w-0 flex-1 break-all font-mono text-[12px] leading-5 text-slate-700">{p}</span>
              <span className="shrink-0 text-[12px] font-medium text-indigo-600">{t("使用")}</span>
            </button>
          ))}
        </div>
      </Modal>

      {/* Reset stats confirm */}
      <Modal
        open={resetConfirmOpen}
        onClose={() => (resetting ? undefined : setResetConfirmOpen(false))}
        title={t("重置全部统计")}
        subtitle={t("将全局与所有模型的 prompt / generated token 数、请求数清零，且不可恢复。")}
        icon={<AlertTriangle className="h-[18px] w-[18px] !text-rose-600" />}
        size="sm"
        footer={
          <>
            <Button variant="ghost" onClick={() => setResetConfirmOpen(false)} disabled={resetting}>
              {t("取消")}</Button>
            <Button variant="danger" icon={<Trash2 className="h-4 w-4" />} loading={resetting} onClick={handleResetStats}>
              {t("确认重置")}</Button>
          </>
        }
      >
        <p className="text-[13px] leading-6 text-slate-600">
          {t("重置后")}{" "}<span className="font-mono text-[12px]">stats.json</span> {t("会回到全 0 状态，模型登记与设置不受影响。")}</p>
      </Modal>

      {/* Delete logs confirm */}
      <Modal
        open={deleteLogsOpen}
        onClose={() => (deletingLogs ? undefined : setDeleteLogsOpen(false))}
        title={t("删除全部日志")}
        subtitle={t("将删除 logs 目录下所有过往的 llama-server 日志文件，且不可恢复。")}
        icon={<AlertTriangle className="h-[18px] w-[18px] !text-rose-600" />}
        size="sm"
        footer={
          <>
            <Button variant="ghost" onClick={() => setDeleteLogsOpen(false)} disabled={deletingLogs}>
              {t("取消")}</Button>
            <Button variant="danger" icon={<Trash2 className="h-4 w-4" />} loading={deletingLogs} onClick={handleDeleteLogs}>
              {t("确认删除")}</Button>
          </>
        }
      >
        <p className="text-[13px] leading-6 text-slate-600">
          {t("模型、设置与统计数据不受影响；正在运行中的日志文件可能因被占用而跳过。")}</p>
      </Modal>

      <LanAccessConfirmModal
        open={lan.confirmOpen}
        pending={lan.pending}
        port={saved?.proxy_port ?? draft.proxy_port}
        ruleName={lan.status?.firewall_rule_name ?? draft.firewall_rule_name}
        onCancel={lan.cancelConfirm}
        onConfirm={lan.confirmEnable}
      />
    </div>
  );
}

function LanInfoTile({
  label,
  value,
  hint,
  tone = "slate",
}: {
  label: string;
  value: ReactNode;
  hint: string;
  tone?: "slate" | "emerald" | "amber" | "rose";
}) {
  const valueColor = {
    slate: "text-slate-800",
    emerald: "text-emerald-700",
    amber: "text-amber-700",
    rose: "text-rose-600",
  }[tone];
  return (
    <div className="rounded-xl border border-slate-200 bg-white px-3.5 py-2.5" data-tooltip={hint}>
      <div className="text-[11px] font-medium text-slate-400">{label}</div>
      <div className={cx("mt-1 truncate text-[13px] font-semibold", valueColor)}>{value}</div>
    </div>
  );
}

function Section({
  icon,
  title,
  desc,
  action,
  children,
}: {
  icon: ReactNode;
  title: string;
  desc: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Card className="p-6">
      <div className="flex items-start gap-3.5">
        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600">{icon}</div>
        <div className="min-w-0 flex-1">
          <h3 className="text-[15px] font-semibold text-slate-900">{title}</h3>
          <p className="mt-0.5 text-xs leading-5 text-slate-500">{desc}</p>
        </div>
        {action && <div className="shrink-0">{action}</div>}
      </div>
      <div className="mt-5">{children}</div>
    </Card>
  );
}
