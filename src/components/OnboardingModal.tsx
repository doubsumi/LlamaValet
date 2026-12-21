import { useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  ExternalLink,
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
import { api, errText, type OnboardingStatus, type ServerCheck } from "../lib/api";
import { formatBytes } from "../lib/format";
import { approxSizeBytes, detectPlatformOs, downloadUrlFor, findCatalogModel, llamaDownloadFor } from "../lib/recommendation";
import { useI18n } from "../lib/i18n";

type Busy = null | "detect" | "find" | "server" | "model" | "dir";

/**
 * M7 onboarding modal (GUI design principles §10): shown once the silent startup detection
 * reports that `llama-server.exe` or GGUF models are missing. Guides the beginner to
 * download llama-server and offers a hardware-matched sample GGUF, with inline actions
 * (auto-find, pick exe, pick GGUF / folder) that re-run detection afterwards.
 */
export function OnboardingModal({
  status,
  onRefresh,
  onClose,
}: {
  status: OnboardingStatus;
  onRefresh: () => Promise<OnboardingStatus | null>;
  onClose: () => void;
}) {
  const { t, lang } = useI18n();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState<Busy>(null);
  const [error, setError] = useState<string | null>(null);
  const [serverChoices, setServerChoices] = useState<string[]>([]);
  const [versionNote, setVersionNote] = useState<string | null>(null);
  const [updatingConfig, setUpdatingConfig] = useState(false);

  const server = status.llama_server;
  const models = status.models;
  const rec = status.recommendation;
  const noModel = rec.status === "no_model";
  const recDefault = findCatalogModel(status.model_catalog, rec.default_model);
  const platform = detectPlatformOs();
  const llamaDl = llamaDownloadFor(status.llama_downloads, platform, lang);
  const hardware = status.hardware;
  const anyBusy = busy !== null;

  const openLink = async (url: string, toastText: string) => {
    try {
      await api.openExternalUrl(url);
      toast("info", toastText);
    } catch (err) {
      setError(errText(err));
    }
  };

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
    <Modal
      open
      onClose={anyBusy ? () => undefined : onClose}
      closeOnBackdrop={false}
      title={t("欢迎使用 LlamaValet")}
      subtitle={t("首次使用引导：两步准备好本地模型环境，全部在本机完成。")}
      icon={<Sparkles className="h-[18px] w-[18px]" />}
      size="md"
      bodyClassName="app-scroll flex-1 overflow-y-auto px-14 py-7"
      footer={
        <>
          {status.needs_setup && (
            <Button variant="ghost" onClick={onClose} disabled={anyBusy}>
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
            <ServerOkLine server={server} versionNote={versionNote} />
          ) : (
            <>
              <p className="text-[12.5px] leading-5 text-slate-600">
                {t("LlamaValet 通过 llama.cpp 的")}{" "}<span className="font-mono text-[12px] text-slate-800">llama-server.exe</span>{" "}{t("运行模型，目前还没有检测到它。")}</p>
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <Button
                  variant="primary"
                  size="sm"
                  icon={<Download className="h-3.5 w-3.5" />}
                  data-tooltip={t("点击后由默认浏览器直接下载适用于当前系统的 llama-server 压缩包")}
                  onClick={() => {
                    if (llamaDl) {
                      void openLink(
                        llamaDl.url,
                        t("已在浏览器开始下载 llama-server：{file}", { file: llamaDl.fileName }),
                      );
                    } else {
                      void openLink(
                        status.llama_cpp_releases_url,
                        t("已在浏览器打开 llama.cpp 发布页：下载 Windows x64 压缩包并解压即可"),
                      );
                    }
                  }}
                >
                  {t("下载 llama-server")}</Button>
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
              <p className="mt-2.5 text-[11.5px] leading-5 text-slate-500">
                {t("步骤：点击「下载 llama-server」自动下载适配当前系统的压缩包 → 解压到任意目录（如")}{" "}<span className="font-mono text-[11px]">D:\llama.cpp</span>{t("）→ 点「自动查找」，或直接选择解压出的 llama-server.exe。")}</p>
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
                className="mt-3"
              />

              <div className="mt-3 flex flex-wrap items-center gap-2">
                {rec.status === "ok" && recDefault && (
                  <Button
                    variant="primary"
                    size="sm"
                    icon={<ExternalLink className="h-3.5 w-3.5" />}
                    data-tooltip={t("点击后由默认浏览器直接下载 GGUF 文件（约 {formatBytes}）", {
                      formatBytes: formatBytes(approxSizeBytes(recDefault)),
                    })}
                    onClick={() =>
                      void openLink(
                        downloadUrlFor(recDefault, lang),
                        t("已在浏览器开始下载 {name}（约 {formatBytes}）", {
                          name: recDefault.display_name,
                          formatBytes: formatBytes(approxSizeBytes(recDefault)),
                        }),
                      )
                    }
                  >
                    {t("下载推荐 GGUF")}</Button>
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
              <p className="mt-2.5 text-[11.5px] leading-5 text-slate-500">
                {t("下载完成后点「选择 GGUF 文件…」，或放进任意目录后点「选择模型目录…」。")}</p>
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
          {t("检测时间 {slice}· 设置与模型仅保存在本机，应用后台不联网；下载按钮仅在点击时打开默认浏览器。", { slice: status.checked_at.slice(11, 19) })}</div>
      </div>
    </Modal>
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
