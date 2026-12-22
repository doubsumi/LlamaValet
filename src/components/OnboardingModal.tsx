import { useEffect, useRef, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import {
  AlertTriangle,
  CheckCircle2,
  Download,

  FilePlus2,
  FileStack,
  FolderOpen,
  Loader2,
  PartyPopper,
  RefreshCw,
  Server,
  Sparkles,
} from "lucide-react";
import { Button, Modal, cx } from "./ui";
import { RecommendationCard } from "./RecommendationCard";
import { CopyErrorButton } from "./CopyErrorButton";
import { useToast } from "./toast";
import { api, errText, type CatalogModel, type OnboardingStatus, type ServerCheck } from "../lib/api";
import { formatBytes } from "../lib/format";
import { approxSizeBytes, backendShortLabel, detectPlatformOs, findCatalogModel, llamaBundleFor } from "../lib/recommendation";
import {
  clearPendingLlamaDownload,
  readPendingLlamaDownload,
  savePendingLlamaDownload,
  type PendingLlamaDownload,
} from "../lib/llamaDownload";
import { latestGroup, useDownloadJobs } from "../lib/useDownloadJobs";
import { DownloadProgressPanel } from "./DownloadProgressPanel";
import { useI18n } from "../lib/i18n";

type Busy = null | "detect" | "find" | "server" | "model" | "dir" | "download" | "extract" | "modelDownload";

/**
 * M7 onboarding modal (GUI design principles §10): shown once the silent startup detection
 * reports that `llama-server.exe` or GGUF models are missing. Guides the beginner to
 * download llama-server and offers a hardware-matched sample GGUF, with inline actions
 * (auto-find, pick exe, pick GGUF / folder) that re-run detection afterwards.
 */
export function OnboardingModal({
  status,
  onRefresh,
  onClose: onCloseRequest,
}: {
  status: OnboardingStatus;
  onRefresh: () => Promise<OnboardingStatus | null>;
  onClose: (downloading?: boolean) => void;
}) {
  const { t, lang } = useI18n();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState<Busy>(null);
  const [error, setError] = useState<string | null>(null);
  const [serverChoices, setServerChoices] = useState<string[]>([]);
  const [versionNote, setVersionNote] = useState<string | null>(null);
  const [updatingConfig, setUpdatingConfig] = useState(false);
  const [pending, setPending] = useState<PendingLlamaDownload | null>(() => readPendingLlamaDownload());
  const [assistOpen, setAssistOpen] = useState(false);
  const [assistBusy, setAssistBusy] = useState<null | "pick" | "extract">(null);
  const [assistError, setAssistError] = useState<string | null>(null);
  const assistCheckedRef = useRef("");

  const server = status.llama_server;
  const models = status.models;
  const rec = status.recommendation;
  const noModel = rec.status === "no_model";
  const recDefault = findCatalogModel(status.model_catalog, rec.default_model);
  const platform = detectPlatformOs();
  const bundle = llamaBundleFor(status.llama_downloads, platform, lang, status.llama_variant);
  const hardware = status.hardware;
  const anyBusy = busy !== null;
  // Closing is always allowed; the parent decides whether to unmount or keep hidden for downloads.
  const onClose = () => onCloseRequest(busy === "download" || busy === "modelDownload");
  const allJobs = useDownloadJobs();
  const llamaDownloadJobs = latestGroup(allJobs, (j) => j.kind === "llama");
  const ggufDownloadJobs = recDefault
    ? latestGroup(allJobs, (j) => j.kind === "gguf" && j.target === recDefault.key)
    : [];

  const openLink = async (url: string, toastText: string) => {
    try {
      await api.openExternalUrl(url);
      toast("info", toastText);
    } catch (err) {
      setError(errText(err));
    }
  };

  const checkAssist = async (record: PendingLlamaDownload | null) => {
    if (!record || record.dismissed || server.ok) return;
    try {
      const chk = await api.checkLlamaDownloads(record.fileNames);
      const ready =
        chk.archives.length === record.fileNames.length &&
        chk.archives.every((a) => a.exists && a.bytes > 0);
      if (ready) setAssistOpen(true);
    } catch {
      // Background check stays silent; the normal download guidance remains available.
    }
  };

  const downloadServer = async () => {
    if (!bundle) {
      void openLink(
        status.llama_cpp_releases_url,
        t("已在浏览器打开 llama.cpp 发布页：下载 Windows x64 压缩包并解压即可"),
      );
      return;
    }
    if (bundle.legacy) {
      const first = bundle.files[0];
      void openLink(
        first.url,
        t("已在浏览器开始下载 llama-server：{file}", { file: first.fileName }),
      );
      return;
    }
    setBusy("download");
    setError(null);
    try {
      const res = await api.downloadLlamaBundle(bundle.variant, lang);
      const record: PendingLlamaDownload = {
        variant: bundle.variant,
        label: bundle.label,
        fileNames: res.files.map((f) => f.file_name),
        downloadedAt: Date.now(),
      };
      savePendingLlamaDownload(record);
      setPending(record);
      const suffix = server.ok ? t("解压后请在「运行环境」中把路径指向新的 llama-server.exe。") : "";
      if (bundle.hasDlls) {
        toast(
          "success",
          t("已下载 llama-server（{label}）的两个压缩包到下载目录：{files}。请把两个包解压到同一目录（DLLs 运行库与 llama-server.exe 放在一起）。", {
            label: bundle.label,
            files: record.fileNames.join("、"),
          }) + suffix,
        );
      } else {
        toast(
          "success",
          t("已下载 llama-server（{label}）到下载目录：{file}", {
            label: bundle.label,
            file: record.fileNames[0] ?? "",
          }) + suffix,
        );
      }
      await checkAssist(record);
    } catch (err) {
      setError(t("下载 llama-server 失败：{errText}", { errText: errText(err) }));
    } finally {
      setBusy(null);
    }
  };

  const downloadModel = async (model: CatalogModel) => {
    if (anyBusy) return;
    setBusy("modelDownload");
    setError(null);
    try {
      const res = await api.downloadGgufModel(model.key, lang);
      void queryClient.invalidateQueries({ queryKey: ["models"] });
      toast("success", t("已下载并登记模型「{name}」（{file}）", { name: model.display_name, file: res.file_name }));
      await onRefresh();
    } catch (err) {
      setError(t("下载模型失败：{errText}", { errText: errText(err) }));
    } finally {
      setBusy(null);
    }
  };

  const dismissAssist = () => {
    if (!pending) return;
    const next: PendingLlamaDownload = { ...pending, dismissed: true };
    savePendingLlamaDownload(next);
    setPending(next);
    setAssistOpen(false);
    setAssistError(null);
  };

  const assistExtract = async () => {
    if (!pending || assistBusy) return;
    setAssistError(null);
    setAssistBusy("pick");
    let picked: string | null = null;
    try {
      const res = await openDialog({
        multiple: false,
        directory: true,
        title: t("选择存放解压后 llama-server 的目录"),
      });
      if (typeof res === "string") picked = res;
    } catch (err) {
      setAssistError(errText(err));
      setAssistBusy(null);
      return;
    }
    if (!picked) {
      setAssistBusy(null);
      return;
    }
    setAssistBusy("extract");
    try {
      const result = await api.extractLlamaArchives(pending.fileNames, picked);
      clearPendingLlamaDownload();
      setPending(null);
      setAssistOpen(false);
      void queryClient.invalidateQueries({ queryKey: ["config"] });
      toast("success", t("已解压并归档到 {dir}，已自动配置 llama-server", { dir: result.dest_dir }));
      await onRefresh();
    } catch (err) {
      setAssistError(t("解压失败：{errText}", { errText: errText(err) }));
    } finally {
      setAssistBusy(null);
    }
  };

  // Detection for "archives already downloaded but not extracted yet": whenever detection
  // still cannot find llama-server and a recorded bundle exists on disk, offer assisted extraction.
  useEffect(() => {
    if (server.ok || !pending || pending.dismissed || assistOpen) return;
    const key = `${pending.downloadedAt}:${status.checked_at}`;
    if (assistCheckedRef.current === key) return;
    assistCheckedRef.current = key;
    void checkAssist(pending);
  }, [pending, server.ok, status.checked_at, assistOpen]);

  const recheck = async (silent = false) => {
    setBusy("detect");
    setError(null);
    try {
      const fresh = await onRefresh();
      if (fresh && !silent) {
        toast(fresh.needs_setup ? "info" : "success", fresh.needs_setup ? t("仍未检测完整，请按引导继续操作") : t("运行环境已就绪"));
      }
    } finally {
      setBusy(null);
    }
  };

  const updateRecommendation = async () => {
    setUpdatingConfig(true);
    setError(null);
    try {
      const info = await api.updateModelRecommendation();
      toast("success", t("推荐配置已更新：版本 {version}（来源：{source}）", { version: info.version, source: info.source }));
      await onRefresh();
    } catch (err) {
      setError(errText(err));
    } finally {
      setUpdatingConfig(false);
    }
  };

  const applyServerPath = async (path: string) => {
    setBusy("server");
    setError(null);
    setServerChoices([]);
    try {
      const version = await api.testLlamaServer(path);
      setVersionNote(version.split(/\r?\n/).find((l) => l.trim()) ?? version);
      const cfg = await api.getConfig();
      const saved = await api.setConfig({ ...cfg, llama_server_path: path });
      queryClient.setQueryData(["config"], saved);
      toast("success", t("已配置 llama-server：{path}", { path: path }));
      await onRefresh();
    } catch (err) {
      setError(t("所选文件无法通过校验：{errText}。请确认选择的是 llama.cpp 发行包里的 llama-server.exe。", { errText: errText(err) }));
    } finally {
      setBusy(null);
    }
  };

  const findServer = async () => {
    setBusy("find");
    setError(null);
    setServerChoices([]);
    try {
      const paths = await api.findLlamaServer();
      if (paths.length === 0) {
        setError(
          t("没有在常见位置找到 llama-server.exe。请先点击「下载 llama-server」下载并解压，再点「自动查找」或「选择 llama-server.exe…」。"),
        );
      } else if (paths.length === 1) {
        await applyServerPath(paths[0]);
      } else {
        setServerChoices(paths);
      }
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy((prev) => (prev === "find" ? null : prev));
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
      if (typeof picked === "string") await applyServerPath(picked);
    } catch (err) {
      setError(errText(err));
    }
  };

  const browseModelFile = async () => {
    setBusy("model");
    setError(null);
    try {
      const picked = await openDialog({
        multiple: false,
        directory: false,
        title: t("选择已下载的 GGUF 模型文件"),
        filters: [{ name: t("GGUF 模型"), extensions: ["gguf"] }],
      });
      if (typeof picked !== "string") return;
      const result = await api.addModelFile(picked);
      if (result.already_exists) {
        toast("info", t("该模型已在列表中：「{name}」", { name: result.entry.name }));
      } else {
        toast("success", t("已登记模型「{name}」，现在可以在 Dashboard 启动它了", { name: result.entry.name }));
      }
      void queryClient.invalidateQueries({ queryKey: ["models"] });
      const fresh = await onRefresh();
      if (fresh && !fresh.needs_setup) toast("success", t("运行环境已就绪，可以开始使用了"));
    } catch (err) {
      setError(t("添加模型失败：{errText}", { errText: errText(err) }));
    } finally {
      setBusy(null);
    }
  };

  const browseModelDir = async () => {
    setError(null);
    try {
      const picked = await openDialog({
        multiple: false,
        directory: true,
        title: t("选择存放 GGUF 模型的目录"),
      });
      if (typeof picked !== "string") return;
      setBusy("dir");
      const cfg = await api.getConfig();
      if (!cfg.model_scan_roots.some((r) => r.toLowerCase() === picked.toLowerCase())) {
        const saved = await api.setConfig({ ...cfg, model_scan_roots: [...cfg.model_scan_roots, picked] });
        queryClient.setQueryData(["config"], saved);
      }
      const summary = await api.scanModels({ roots: [picked] });
      if (summary.models_added > 0) {
        toast("success", t("扫描完成：新登记 {models_added} 个模型", { models_added: summary.models_added }));
      } else if (summary.total_models > 0) {
        toast("info", t("该目录中的模型已经登记过了"));
      } else {
        setError(t("该目录下没有找到有效的 GGUF 模型文件（需大于 1 MB）。请确认下载已完成，或直接点击「选择 GGUF 文件…」。"));
      }
      void queryClient.invalidateQueries({ queryKey: ["models"] });
      const fresh = await onRefresh();
      if (fresh && !fresh.needs_setup) toast("success", t("运行环境已就绪，可以开始使用了"));
    } catch (err) {
      setError(t("扫描目录失败：{errText}", { errText: errText(err) }));
    } finally {
      setBusy((prev) => (prev === "dir" ? null : prev));
    }
  };

  return (
    <>
    <Modal
      open
      onClose={onClose}
      closeOnBackdrop={false}
      title={t("欢迎使用 LlamaValet")}
      subtitle={t("首次使用引导：两步准备好本地模型环境，全部在本机完成。")}
      icon={<Sparkles className="h-[18px] w-[18px]" />}
      size="md"
      bodyClassName="app-scroll flex-1 overflow-y-auto px-14 py-7"
      footer={
        <>
          {status.needs_setup && (
            <Button variant="ghost" onClick={onClose}>
              {t("稍后再说")}</Button>
          )}
          <Button
            variant="secondary"
            icon={<RefreshCw className="h-4 w-4" />}
            loading={busy === "detect"}
            disabled={anyBusy}
            onClick={() => void recheck()}
          >
            {t("重新检测")}</Button>
          {!status.needs_setup && (
            <Button variant="primary" icon={<CheckCircle2 className="h-4 w-4" />} onClick={onClose}>
              {t("开始使用")}</Button>
          )}
        </>
      }
    >
      <div className="space-y-3">
        {!status.needs_setup && !noModel && (
          <div className="flex items-start gap-2.5 rounded-xl border border-emerald-200 bg-emerald-50/70 px-4 py-3 text-[12.5px] leading-5 text-emerald-800">
            <PartyPopper className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{t("运行环境已就绪：llama-server 与 GGUF 模型都检测到了，点击「开始使用」选择模型即可。")}</span>
          </div>
        )}

        {noModel ? (
          <RecommendationCard
            status={status}
            onOpenUrl={(url, toastText) => void openLink(url, toastText)}
            onUpdateConfig={() => void updateRecommendation()}
            updatingConfig={updatingConfig}
            onDownloaded={() => void onRefresh()}
          />
        ) : (
          <>
        {/* Step 1: llama-server */}
        <StepCard
          index={1}
          done={server.ok}
          title={t("llama-server 推理引擎")}
          statusText={server.ok ? (server.auto_configured ? t("已自动找到") : t("已配置")) : t("未检测到")}
        >
          {server.ok ? (
            <>
              <ServerOkLine server={server} versionNote={versionNote} />
              {server.backend && (
                <div className="mt-2 flex flex-wrap items-center gap-1.5">
                  <span className="rounded-md bg-white px-1.5 py-0.5 text-[11px] font-medium text-slate-600 ring-1 ring-inset ring-slate-200">
                    {t("后端：{backend}", {
                      backend:
                        backendShortLabel(server.backend) +
                        (server.cuda_dlls_missing ? ` · ${t("缺少 DLLs")}` : ""),
                    })}
                  </span>
                </div>
              )}
              {server.backend === "cpu" && hardware.has_dedicated_gpu && bundle && !bundle.legacy && (
                <div className="mt-2.5 rounded-xl border border-amber-200 bg-amber-50/70 px-3 py-2.5 text-[12px] leading-5 text-amber-800">
                  <div className="flex items-start gap-2">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <div className="min-w-0 flex-1">
                      <div>
                        {t("当前 llama-server 是 CPU 版，无法使用独立显卡加速。建议下载 GPU 版（{label}）并替换路径。", {
                          label: bundle.label,
                        })}
                      </div>
                      {bundle.hasDlls && (
                        <div className="mt-1 text-[11.5px] leading-5 text-amber-700">
                          {t("会同时下载主包与 DLLs 运行库包，请把两个包解压到同一目录，并让 DLLs 与 llama-server.exe 放在一起。")}
                        </div>
                      )}
                      <div className="mt-2">
                        <Button
                          variant="secondary"
                          size="sm"
                          icon={busy === "download" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
                          disabled={anyBusy}
                          onClick={() => void downloadServer()}
                        >
                          {t("下载 GPU 版（{label}）", { label: bundle.label })}
                        </Button>
                      </div>
                    </div>
                  </div>
                </div>
              )}
              {server.backend === "cuda" && server.cuda_dlls_missing && bundle && !bundle.legacy && (
                <div className="mt-2.5 rounded-xl border border-amber-200 bg-amber-50/70 px-3 py-2.5 text-[12px] leading-5 text-amber-800">
                  <div className="flex items-start gap-2">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <div className="min-w-0 flex-1">
                      <div>
                        {t("检测到 CUDA 版 llama-server，但缺少 CUDA 运行库 DLLs（cudart / cublas）。请把 DLLs 压缩包解压到 llama-server.exe 所在目录。")}
                      </div>
                      <div className="mt-2">
                        <Button
                          variant="secondary"
                          size="sm"
                          icon={busy === "download" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
                          disabled={anyBusy}
                          onClick={() => void downloadServer()}
                        >
                          {t("下载 DLLs 包（{label}）", { label: bundle.label })}
                        </Button>
                      </div>
                    </div>
                  </div>
                </div>
              )}
            </>
          ) : (
            <>
              <p className="text-[12.5px] leading-5 text-slate-600">
                {t("LlamaValet 通过 llama.cpp 的")}{" "}<span className="font-mono text-[12px] text-slate-800">llama-server.exe</span>{" "}{t("运行模型，目前还没有检测到它。")}</p>
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <Button
                  variant="primary"
                  size="sm"
                  icon={busy === "download" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
                  disabled={anyBusy}
                  data-tooltip={t("点击后直接下载适配当前系统与显卡的 llama-server 压缩包到系统下载目录")}
                  onClick={() => void downloadServer()}
                >
                  {bundle && bundle.label ? t("下载 llama-server（{label}）", { label: bundle.label }) : t("下载 llama-server")}</Button>
                <Button
                  variant="secondary"
                  size="sm"
                  icon={busy === "find" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FolderOpen className="h-3.5 w-3.5" />}
                  disabled={anyBusy}
                  data-tooltip={t("在 PATH、Program Files、用户目录及各磁盘的 llama* 目录中自动查找")}
                  onClick={() => void findServer()}
                >
                  {t("自动查找")}</Button>
                <Button
                  variant="secondary"
                  size="sm"
                  icon={busy === "server" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FilePlus2 className="h-3.5 w-3.5" />}
                  disabled={anyBusy}
                  data-tooltip={t("手动选择已经解压好的 llama-server.exe")}
                  onClick={() => void browseServer()}
                >
                  {t("选择 llama-server.exe…")}</Button>
              </div>
              {bundle?.hasDlls ? (
                <p className="mt-2.5 text-[11.5px] leading-5 text-slate-500">
                  {t("将同时下载两个压缩包：{main} 与 {dlls}。请把两个包都解压到同一目录（如 D:\\llama.cpp），确保 DLLs 运行库与 llama-server.exe 放在一起，然后点「自动查找」。下载完成后如尚未解压，会提示协助解压归档。", {
                    main: bundle.files[0]?.fileName ?? "",
                    dlls: bundle.files.find((f) => f.role === "dlls")?.fileName ?? "",
                  })}
                </p>
              ) : (
                <p className="mt-2.5 text-[11.5px] leading-5 text-slate-500">
                  {t("步骤：点击「下载 llama-server」直接下载适配当前系统与显卡的压缩包到系统下载目录 → 解压到任意目录（如")}{" "}<span className="font-mono text-[11px]">D:\llama.cpp</span>{t("）→ 点「自动查找」，或直接选择解压出的 llama-server.exe。")}</p>
              )}
              {serverChoices.length > 0 && (
                <div className="mt-3 rounded-xl border border-slate-200 bg-slate-50/60 p-1.5">
                  <div className="px-2 pb-1 pt-1 text-[11px] font-medium text-slate-500">
                    {t("找到多个 llama-server，点击选择要使用的一个：")}</div>
                  <div className="app-scroll max-h-32 space-y-1 overflow-y-auto">
                    {serverChoices.map((p) => (
                      <button
                        key={p}
                        type="button"
                        disabled={anyBusy}
                        onClick={() => void applyServerPath(p)}
                        className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left transition hover:bg-indigo-50/70 disabled:opacity-60"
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
            </>
          )}
          {busy === "download" && llamaDownloadJobs.length > 0 && (
            <DownloadProgressPanel jobs={llamaDownloadJobs} className="mt-3" />
          )}
        </StepCard>

        {/* Step 2: GGUF models */}
        <StepCard
          index={2}
          done={models.registered > 0}
          title={t("GGUF 模型文件")}
          statusText={
            models.registered > 0
              ? t("已登记 {registered} 个", { registered: models.registered })
              : t("未检测到")
          }
        >
          {models.registered > 0 ? (
            <div className="flex items-start gap-2 text-[12.5px] leading-5 text-slate-600">
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-500" />
              <span>
                {models.auto_registered > 0
                  ? t("已自动检测并登记 {auto_registered} 个 GGUF 模型，现在可以在 Dashboard 选择模型启动了。", { auto_registered: models.auto_registered })
                  : t("模型库中已有 {registered} 个 GGUF 模型，可以随时启动。", { registered: models.registered })}
              </span>
            </div>
          ) : (
            <>
              <p className="text-[12.5px] leading-5 text-slate-600">
                {t("还没有可用的 GGUF 模型。下面是按你的电脑配置挑选的入门示例，下载一个就能开始对话。")}</p>

              <RecommendationCard
                status={status}
                onOpenUrl={(url, toastText) => void openLink(url, toastText)}
                onUpdateConfig={() => void updateRecommendation()}
                updatingConfig={updatingConfig}
                onDownloaded={() => void onRefresh()}
                className="mt-3"
              />

              <div className="mt-3 flex flex-wrap items-center gap-2">
                {rec.status === "ok" && recDefault && (
                  <Button
                    variant="primary"
                    size="sm"
                    icon={busy === "modelDownload" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
                    disabled={anyBusy}
                    data-tooltip={t("点击后由应用直接下载推荐 GGUF 到系统下载目录并自动登记（约 {formatBytes}）", {
                      formatBytes: formatBytes(approxSizeBytes(recDefault)),
                    })}
                    onClick={() => void downloadModel(recDefault)}
                  >
                    {busy === "modelDownload" ? t("正在下载 GGUF…") : t("下载推荐 GGUF")}</Button>
                )}
                <Button
                  variant="secondary"
                  size="sm"
                  icon={busy === "model" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FileStack className="h-3.5 w-3.5" />}
                  disabled={anyBusy}
                  data-tooltip={t("已经下载了 .gguf 文件？点击选择它（同目录的分片会自动合并）")}
                  onClick={() => void browseModelFile()}
                >
                  {t("选择 GGUF 文件…")}</Button>
                <Button
                  variant="secondary"
                  size="sm"
                  icon={busy === "dir" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FolderOpen className="h-3.5 w-3.5" />}
                  disabled={anyBusy}
                  data-tooltip={t("选择存放 GGUF 文件的目录，加入扫描根目录并立即扫描登记")}
                  onClick={() => void browseModelDir()}
                >
                  {t("选择模型目录…")}</Button>
              </div>
              {busy === "modelDownload" && ggufDownloadJobs.length > 0 && (
                <DownloadProgressPanel jobs={ggufDownloadJobs} className="mt-3" />
              )}
              <p className="mt-2.5 text-[11.5px] leading-5 text-slate-500">
                {t("下载完成后会自动登记到模型库；也可以点「选择 GGUF 文件…」或「选择模型目录…」手动添加。")}</p>
            </>
          )}
        </StepCard>
          </>
        )}

        {error && (
          <div className="rounded-xl border border-amber-200 bg-amber-50/70 px-4 py-3">
            <div className="flex items-start gap-2 text-[12px] leading-5 text-amber-800">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <span className="min-w-0 flex-1 whitespace-pre-wrap break-words">{error}</span>
            </div>
            <div className="mt-2 pl-6">
              <CopyErrorButton
                title={t("新手引导：环境检测或操作失败")}
                message={error}
                extra={{
                  阶段: "onboarding",
                  "llama-server 路径": server.configured_path || "(empty)",
                  "已登记模型数": models.registered,
                  "内存字节": hardware.ram_total_bytes,
                  "显存字节": hardware.vram_total_bytes ?? "(none)",
                  "GPU": hardware.gpu_name ?? "(none)",
                }}
              />
            </div>
          </div>
        )}

        <div className="text-[11px] leading-4 text-slate-400">
          {t("检测时间 {slice}· 设置与模型仅保存在本机，应用后台不联网；下载仅在你点击按钮后发起。", { slice: status.checked_at.slice(11, 19) })}</div>
      </div>
    </Modal>
    {assistOpen && pending && (
      <div className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-900/45 p-4 backdrop-blur-[2px]">
        <div
          role="dialog"
          aria-modal="true"
          aria-label={t("协助解压 llama-server")}
          className="animate-modal-in w-full max-w-md rounded-2xl bg-white p-5 shadow-2xl shadow-slate-900/20 ring-1 ring-slate-900/5"
        >
          <div className="flex items-start gap-3">
            <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600">
              <FolderOpen className="h-4 w-4" />
            </div>
            <div className="min-w-0 flex-1">
              <h3 className="text-[14px] font-semibold text-slate-900">{t("协助解压 llama-server")}</h3>
              <p className="mt-1.5 text-[12.5px] leading-5 text-slate-600">
                {t("检测到您已经下载了 llama-server 压缩包（{files}），但还没有解压归档，因此尚未检测到运行环境。是否由我帮您把压缩包解压并放到同一目录？", {
                  files: pending.fileNames.join("、"),
                })}
              </p>
              {bundle?.hasDlls && (
                <p className="mt-1 text-[11.5px] leading-5 text-slate-500">
                  {t("两个压缩包会解压到同一目录，DLLs 运行库与 llama-server.exe 放在一起。")}
                </p>
              )}
              {assistError && (
                <p className="mt-2 break-words rounded-lg bg-rose-50 px-2.5 py-1.5 text-[12px] leading-5 text-rose-600">
                  {assistError}
                </p>
              )}
              <div className="mt-4 flex items-center justify-end gap-2">
                <Button variant="ghost" size="sm" disabled={assistBusy !== null} onClick={dismissAssist}>
                  {t("暂不")}</Button>
                <Button
                  variant="primary"
                  size="sm"
                  icon={assistBusy === "extract" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FolderOpen className="h-3.5 w-3.5" />}
                  loading={assistBusy === "extract"}
                  disabled={assistBusy !== null}
                  onClick={() => void assistExtract()}
                >
                  {t("帮我解压并归档")}</Button>
              </div>
            </div>
          </div>
        </div>
      </div>
    )}
    </>
  );
}

function StepCard({
  index,
  done,
  title,
  statusText,
  children,
}: {
  index: number;
  done: boolean;
  title: string;
  statusText: string;
  children: ReactNode;
}) {
  return (
    <section
      className={cx(
        "rounded-2xl border px-4 py-3 transition-colors",
        done ? "border-emerald-200 bg-emerald-50/30" : "border-slate-200 bg-slate-50/50",
      )}
    >
      <div className="flex items-center gap-2.5">
        <span
          className={cx(
            "flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[11.5px] font-semibold",
            done ? "bg-emerald-500 text-white" : "bg-indigo-600 text-white",
          )}
        >
          {done ? <CheckCircle2 className="h-3.5 w-3.5" /> : index}
        </span>
        <h3 className="min-w-0 flex-1 text-[13.5px] font-semibold text-slate-900">{title}</h3>
        <span
          className={cx(
            "shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium",
            done ? "bg-emerald-100 text-emerald-700" : "bg-slate-200/80 text-slate-600",
          )}
        >
          {statusText}
        </span>
      </div>
      <div className="mt-2.5 pl-[34px]">{children}</div>
    </section>
  );
}

function ServerOkLine({ server, versionNote }: { server: ServerCheck; versionNote: string | null }) {
  const { t } = useI18n();
  return (
    <div className="flex items-start gap-2 text-[12.5px] leading-5 text-slate-600">
      <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-500" />
      <div className="min-w-0">
        <div className="break-all font-mono text-[11.5px] text-slate-700">{server.configured_path}</div>
        <div className="mt-0.5 text-[11.5px] text-slate-500">
          {server.auto_configured ? t("已自动检测并填入配置") : t("已配置")}
          {versionNote && (
            <>
              <span className="mx-1.5 text-slate-300">·</span>
              <span>--version：{versionNote}</span>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
