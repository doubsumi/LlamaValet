import { useEffect, useRef, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { listen } from "@tauri-apps/api/event";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import {
  AlertTriangle,
  Boxes,
  Copy,
  FilePlus2,
  FileStack,
  FolderOpen,
  FolderSearch,
  HardDriveDownload,
  PencilLine,
  Play,
  Settings2,
  Trash2,
} from "lucide-react";
import type { PageKey } from "../components/Sidebar";
import { ModelEditModal } from "../components/ModelEditModal";
import { StartModelModal } from "../components/StartModelModal";
import { PageHeader } from "../components/PageHeader";
import { useToast } from "../components/toast";
import { Badge, Button, Card, Dot, EmptyState, Field, Modal, cx, inputClass } from "../components/ui";
import { api, errText, type InstanceState, type ModelEntry, type ScanProgress } from "../lib/api";
import { copyText, modelSearchUrl } from "../lib/clipboard";
import { formatBytes, formatDuration, formatNumber, formatNgl, hasCpuMoeArg, splitPath } from "../lib/format";
import { usePageLive } from "../lib/usePageLive";
import { useI18n } from "../lib/i18n";

type ScanMode = "roots" | "disk";

const ACTIVE_STATES: InstanceState[] = ["starting", "running", "stopping", "failed"];

export function ModelsPage({ onNavigate, isActive }: { onNavigate: (page: PageKey) => void; isActive: boolean }) {
  const { t } = useI18n();
  const toast = useToast();
  const queryClient = useQueryClient();
  const live = usePageLive(isActive);
  const modelsQuery = useQuery({ queryKey: ["models"], queryFn: api.listModels, enabled: isActive });
  const configQuery = useQuery({ queryKey: ["config"], queryFn: api.getConfig, enabled: isActive });
  const activeQuery = useQuery({
    queryKey: ["active"],
    queryFn: api.getActiveInstance,
    enabled: isActive,
    refetchInterval: live ? 2000 : false,
  });
  const models = modelsQuery.data ?? [];

  const [scanning, setScanning] = useState<ScanMode | null>(null);
  const [progress, setProgress] = useState<ScanProgress | null>(null);
  const [editTarget, setEditTarget] = useState<ModelEntry | null>(null);
  const [startTarget, setStartTarget] = useState<ModelEntry | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ModelEntry | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [diskConfirmOpen, setDiskConfirmOpen] = useState(false);
  const [noRootsOpen, setNoRootsOpen] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [addPath, setAddPath] = useState("");
  const [addError, setAddError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [highlight, setHighlight] = useState<{ id: string; tick: number } | null>(null);

  // Stream scan progress events from the backend.
  useEffect(() => {
    const unlisten = listen<ScanProgress>("scan-progress", (event) => {
      setProgress(event.payload);
    });
    return () => {
      void unlisten.then((fn) => fn());
    };
  }, []);

  // Invalidate the active-instance query whenever the backend reports a state transition.
  useEffect(() => {
    const unlisten = listen("instance-changed", () => {
      void queryClient.invalidateQueries({ queryKey: ["active"] });
    });
    return () => {
      void unlisten.then((fn) => fn());
    };
  }, [queryClient]);

  // The duplicate-model highlight fades out after a few seconds.
  useEffect(() => {
    if (!highlight) return;
    const timer = window.setTimeout(() => setHighlight(null), 3200);
    return () => window.clearTimeout(timer);
  }, [highlight]);

  const runScan = async (mode: ScanMode) => {
    setProgress({ scanned_files: 0, found_ggufs: 0, current_dir: "" });
    setScanning(mode);
    try {
      const summary = await api.scanModels({ fullDisk: mode === "disk" });
      toast(
        "success",
        t("扫描完成：新增 {models_added} 个、更新 {models_updated} 个模型（共 {total_models} 个）。", { models_added: summary.models_added, models_updated: summary.models_updated, total_models: summary.total_models }) +
          t("检查 {formatNumber} 个文件，发现 {found_ggufs} 个 GGUF，用时 {formatDuration}。", { formatNumber: formatNumber(summary.scanned_files), found_ggufs: summary.found_ggufs, formatDuration: formatDuration(summary.duration_ms) }),
      );
      await queryClient.invalidateQueries({ queryKey: ["models"] });
    } catch (err) {
      toast("error", errText(err));
    } finally {
      setScanning(null);
      setProgress(null);
    }
  };

  const handleScanRoots = () => {
    const roots = configQuery.data?.model_scan_roots ?? [];
    if (roots.length === 0) {
      setNoRootsOpen(true);
      return;
    }
    void runScan("roots");
  };

  const handleAddFile = async () => {
    const path = addPath.trim();
    if (!path) {
      setAddError(t("请输入或选择 .gguf 文件路径"));
      return;
    }
    setAdding(true);
    setAddError(null);
    try {
      const result = await api.addModelFile(path);
      const entry = result.entry;
      await queryClient.invalidateQueries({ queryKey: ["models"] });
      setAddOpen(false);
      setAddPath("");
      if (result.already_exists) {
        toast("info", t("该模型已在列表中：「{name}」，已为你高亮显示", { name: entry.name }));
      } else {
        toast("success", t("已登记模型「{name}」", { name: entry.name }));
      }
      // A fresh object restarts the highlight timer even when the same row is targeted twice in a row.
      setHighlight({ id: entry.id, tick: Date.now() });
    } catch (err) {
      setAddError(errText(err));
    } finally {
      setAdding(false);
    }
  };

  const pickGgufFile = async () => {
    try {
      const picked = await openDialog({
        multiple: false,
        directory: false,
        title: t("选择 GGUF 模型文件"),
        filters: [{ name: t("GGUF 模型"), extensions: ["gguf"] }],
      });
      if (typeof picked === "string") {
        setAddPath(picked);
        setAddError(null);
      }
    } catch (err) {
      toast("error", errText(err));
    }
  };

  const handleReveal = async (model: ModelEntry) => {
    try {
      await api.revealPath(model.primary_file);
    } catch (err) {
      toast("error", errText(err));
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await api.deleteModel(deleteTarget.id);
      toast("success", t("已移除「{name}」（磁盘文件未删除）", { name: deleteTarget.name }));
      await queryClient.invalidateQueries({ queryKey: ["models"] });
      setDeleteTarget(null);
    } catch (err) {
      toast("error", errText(err));
    } finally {
      setDeleting(false);
    }
  };

  const totalSize = models.reduce((sum, m) => sum + m.size_bytes, 0);
  const roots = configQuery.data?.model_scan_roots ?? [];
  const active = activeQuery.data ?? null;

  return (
    <div>
      <PageHeader
        title={t("模型")}
        description={t("扫描本地 GGUF 模型并登记到模型库；分片文件会自动按命名规则合并为一个模型。")}
        actions={
          <>
            <Button variant="secondary" icon={<Settings2 className="h-4 w-4" />} onClick={() => onNavigate("settings")}>
              {t("设置")}</Button>
            <Button
              variant="secondary"
              icon={<FolderSearch className="h-4 w-4" />}
              loading={scanning === "roots"}
              disabled={scanning !== null}
              onClick={handleScanRoots}
            >
              {t("按根目录扫描")}</Button>
            <Button
              variant="secondary"
              icon={<FilePlus2 className="h-4 w-4" />}
              disabled={scanning !== null}
              onClick={() => {
                setAddError(null);
                setAddOpen(true);
              }}
            >
              {t("添加模型")}</Button>
            <Button
              variant="primary"
              icon={<HardDriveDownload className="h-4 w-4" />}
              loading={scanning === "disk"}
              disabled={scanning !== null}
              onClick={() => setDiskConfirmOpen(true)}
            >
              {t("全盘扫描")}</Button>
          </>
        }
      />

      {/* Scan progress banner */}
      {scanning && (
        <Card className="mb-5 overflow-hidden border-indigo-200/70 bg-gradient-to-r from-indigo-50/80 via-white to-violet-50/70">
          <div className="px-5 pb-4 pt-4">
            <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 text-[13px]">
              <span className="inline-flex items-center gap-2 font-medium text-indigo-700">
                <span className="relative flex h-2 w-2">
                  <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-indigo-400 opacity-70" />
                  <span className="relative inline-flex h-2 w-2 rounded-full bg-indigo-500" />
                </span>
                {scanning === "disk" ? t("正在全盘扫描…") : t("正在扫描模型目录…")}
              </span>
              <span className="text-slate-600">
                {t("已检查")}{" "}<b className="tabular-nums text-slate-900">{formatNumber(progress?.scanned_files ?? 0)}</b> {t("个文件")}</span>
              <span className="text-slate-600">
                {t("发现")}{" "}<b className="tabular-nums text-slate-900">{formatNumber(progress?.found_ggufs ?? 0)}</b> {t("个 GGUF")}</span>
              <span
                className="min-w-0 flex-1 truncate font-mono text-[11.5px] text-slate-400"
                data-tooltip={progress?.current_dir || undefined}
              >
                {progress?.current_dir}
              </span>
            </div>
            <div className="relative mt-3 h-1.5 overflow-hidden rounded-full bg-indigo-100">
              <div className="animate-scan-sweep absolute inset-y-0 w-2/5 rounded-full bg-gradient-to-r from-indigo-500 to-violet-500" />
            </div>
          </div>
        </Card>
      )}

      {models.length === 0 && !modelsQuery.isLoading ? (
        <Card>
          <EmptyState
            icon={<Boxes className="h-6 w-6" />}
            title={t("还没有登记任何模型")}
            description={
              <>
                {t("在设置页添加模型扫描根目录后点击「按根目录扫描」，或直接全盘扫描发现本机的 GGUF 文件； 也可以手动指定单个 .gguf 文件。")}</>
            }
            action={
              <>
                <Button variant="secondary" icon={<FolderSearch className="h-4 w-4" />} onClick={handleScanRoots} disabled={scanning !== null}>
                  {t("按根目录扫描")}</Button>
                <Button variant="primary" icon={<HardDriveDownload className="h-4 w-4" />} onClick={() => setDiskConfirmOpen(true)} disabled={scanning !== null}>
                  {t("全盘扫描")}</Button>
                <Button
                  variant="secondary"
                  icon={<FilePlus2 className="h-4 w-4" />}
                  onClick={() => {
                    setAddError(null);
                    setAddOpen(true);
                  }}
                >
                  {t("手动添加")}</Button>
              </>
            }
          />
        </Card>
      ) : (
        <Card className="overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-5 py-3.5">
            <div className="text-[13px] font-medium text-slate-900">
              {t("已登记模型")}{" "}<span className="tabular-nums text-slate-600">{t("· {length}个 · {formatBytes}", { length: models.length, formatBytes: formatBytes(totalSize) })}</span>
            </div>
            <div className="text-[12px] text-slate-600">{t("扫描根目录：{p}个", { p: roots.length > 0 ? roots.length : 0 })}</div>
          </div>

          <div className="app-scroll max-h-[calc(100vh-270px)] overflow-auto">
            <table className="w-full min-w-[920px] table-fixed border-collapse">
              <colgroup>
                <col className="w-[26%]" />
                <col className="w-[12%]" />
                <col className="w-[34%]" />
                <col className="w-[11%]" />
                <col className="w-[17%]" />
              </colgroup>
              <thead className="sticky top-0 z-10 bg-slate-50/95 backdrop-blur">
                <tr className="text-[12px] text-slate-700">
                  <th className="whitespace-nowrap px-4 py-2.5 text-center font-medium">{t("模型")}</th>
                  <th className="whitespace-nowrap px-4 py-2.5 text-center font-medium">{t("量化")}</th>
                  <th className="whitespace-nowrap px-4 py-2.5 text-center font-medium">{t("文件")}</th>
                  <th className="whitespace-nowrap px-4 py-2.5 text-center font-medium">{t("大小")}</th>
                  <th className="whitespace-nowrap px-4 py-2.5 text-center font-medium">{t("操作")}</th>
                </tr>
              </thead>
              <tbody>
                {modelsQuery.isLoading && (
                  <tr>
                    <td colSpan={5} className="px-5 py-10 text-center text-[13px] text-slate-400">
                      {t("正在读取模型列表…")}</td>
                  </tr>
                )}
                {models.map((model) => (
                  <ModelRow
                    key={model.id}
                    model={model}
                    activeState={
                      active && active.model_id === model.id && ACTIVE_STATES.includes(active.state)
                        ? active.state
                        : null
                    }
                    highlighted={highlight?.id === model.id}
                    onStart={() => setStartTarget(model)}
                    onEdit={() => setEditTarget(model)}
                    onDelete={() => setDeleteTarget(model)}
                    onReveal={() => void handleReveal(model)}
                  />
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {/* Edit modal */}
      <ModelEditModal
        model={editTarget}
        onClose={() => setEditTarget(null)}
        onSaved={async (updated) => {
          toast("success", t("已保存「{name}」的参数", { name: updated.name }));
          setEditTarget(null);
          await queryClient.invalidateQueries({ queryKey: ["models"] });
        }}
      />

      {/* Start config modal */}
      <StartModelModal
        model={startTarget}
        config={configQuery.data}
        onClose={() => setStartTarget(null)}
        onGoSettings={() => {
          setStartTarget(null);
          onNavigate("settings");
        }}
      />

      {/* Delete confirm */}
      <Modal
        open={deleteTarget !== null}
        onClose={() => (deleting ? undefined : setDeleteTarget(null))}
        title={t("从模型库移除")}
        icon={<AlertTriangle className="h-[18px] w-[18px] !text-rose-600" />}
        size="sm"
        footer={
          <>
            <Button variant="ghost" onClick={() => setDeleteTarget(null)} disabled={deleting}>
              {t("取消")}</Button>
            <Button variant="danger" icon={<Trash2 className="h-4 w-4" />} loading={deleting} onClick={handleDelete}>
              {t("移除")}</Button>
          </>
        }
      >
        <p className="text-[13px] leading-6 text-slate-600">
          {t("从列表中移除模型")}{" "}<span className="font-semibold text-slate-900">「{deleteTarget?.name}」</span>？
        </p>
        <p className="mt-1.5 text-[12.5px] leading-5 text-slate-500">
          {t("仅删除登记记录与对应参数，")}<b className="font-medium text-slate-700">{t("不会删除磁盘上的 GGUF 文件")}</b>{t("。之后可随时重新扫描加入。")}</p>
        {deleteTarget && (
          <div className="mt-3 break-all rounded-lg bg-slate-50 px-3 py-2 font-mono text-[11.5px] text-slate-500">
            {deleteTarget.primary_file}
          </div>
        )}
      </Modal>

      {/* Full-disk scan confirm */}
      <Modal
        open={diskConfirmOpen}
        onClose={() => setDiskConfirmOpen(false)}
        title={t("全盘扫描所有磁盘")}
        subtitle={t("将遍历本机所有磁盘分区，快速筛选扩展名为 .gguf 的文件并校验文件头。")}
        icon={<HardDriveDownload className="h-[18px] w-[18px]" />}
        size="sm"
        footer={
          <>
            <Button variant="ghost" onClick={() => setDiskConfirmOpen(false)}>
              {t("取消")}</Button>
            <Button
              variant="primary"
              icon={<HardDriveDownload className="h-4 w-4" />}
              onClick={() => {
                setDiskConfirmOpen(false);
                void runScan("disk");
              }}
            >
              {t("开始扫描")}</Button>
          </>
        }
      >
        <ul className="space-y-2 text-[13px] leading-5 text-slate-600">
          <li className="flex gap-2">
            <span className="mt-[7px] h-1 w-1 shrink-0 rounded-full bg-indigo-400" />
            {t("系统目录与开发缓存（Windows、Program Files、node_modules、.git、.cargo 等）会自动跳过。")}</li>
          <li className="flex gap-2">
            <span className="mt-[7px] h-1 w-1 shrink-0 rounded-full bg-indigo-400" />
            {t("只读取候选文件的前 8 个字节校验 GGUF 文件头，不会加载模型权重。")}</li>
          <li className="flex gap-2">
            <span className="mt-[7px] h-1 w-1 shrink-0 rounded-full bg-indigo-400" />
            {t("已登记的模型会保留你的自定义名称与参数，仅刷新文件大小、分片等信息。")}</li>
        </ul>
      </Modal>

      {/* No scan roots configured */}
      <Modal
        open={noRootsOpen}
        onClose={() => setNoRootsOpen(false)}
        title={t("尚未配置扫描根目录")}
        subtitle={t("按根目录扫描需要先在设置页添加至少一个模型目录。")}
        icon={<AlertTriangle className="h-[18px] w-[18px] !text-amber-600" />}
        size="sm"
        footer={
          <>
            <Button variant="ghost" onClick={() => setNoRootsOpen(false)}>
              {t("取消")}</Button>
            <Button
              variant="secondary"
              icon={<Settings2 className="h-4 w-4" />}
              onClick={() => {
                setNoRootsOpen(false);
                onNavigate("settings");
              }}
            >
              {t("去设置")}</Button>
            <Button
              variant="primary"
              icon={<HardDriveDownload className="h-4 w-4" />}
              onClick={() => {
                setNoRootsOpen(false);
                void runScan("disk");
              }}
            >
              {t("全盘扫描")}</Button>
          </>
        }
      >
        <p className="text-[13px] leading-6 text-slate-600">
          {t("例如可以把")}{" "}<span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[12px]">D:\Models</span> {t("添加为扫描根目录，之后就能快速增量扫描该目录下的模型。")}</p>
      </Modal>

      {/* Manual add */}
      <Modal
        open={addOpen}
        onClose={() => (adding ? undefined : setAddOpen(false))}
        title={t("手动添加模型")}
        subtitle={t("指定一个 .gguf 文件；如果是分片模型，同目录下的其余分片会被自动识别合并。")}
        icon={<FilePlus2 className="h-[18px] w-[18px]" />}
        size="md"
        footer={
          <>
            <Button variant="ghost" onClick={() => setAddOpen(false)} disabled={adding}>
              {t("取消")}</Button>
            <Button variant="primary" icon={<FilePlus2 className="h-4 w-4" />} loading={adding} onClick={handleAddFile}>
              {t("添加")}</Button>
          </>
        }
      >
        <Field label={t("GGUF 文件路径")}>
          <div className="flex gap-2">
            <input
              className={cx(inputClass, "font-mono text-[12.5px]")}
              value={addPath}
              onChange={(e) => {
                setAddPath(e.target.value);
                setAddError(null);
              }}
              placeholder="D:\Models\Qwen2.5-7B-Instruct-Q4_K_M.gguf"
              spellCheck={false}
              onKeyDown={(e) => {
                if (e.key === "Enter") void handleAddFile();
              }}
              autoFocus
            />
            <Button variant="secondary" icon={<FolderOpen className="h-4 w-4" />} onClick={pickGgufFile} className="shrink-0">
              {t("浏览…")}</Button>
          </div>
        </Field>
        <p className="mt-3 text-xs leading-5 text-slate-500">
          {t("添加时会校验文件大小（≥ 1 MiB）与 GGUF 文件头（magic + version 1-3）。若该文件已在模型库中，会提示并高亮已有模型。")}</p>
        {addError && (
          <div className="mt-3 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-[12.5px] leading-5 text-rose-700">
            {addError}
          </div>
        )}
      </Modal>
    </div>
  );
}

function ModelRow({
  model,
  activeState,
  highlighted,
  onStart,
  onEdit,
  onDelete,
  onReveal,
}: {
  model: ModelEntry;
  activeState: InstanceState | null;
  highlighted: boolean;
  onStart: () => void;
  onEdit: () => void;
  onDelete: () => void;
  onReveal: () => void;
}) {
  const { t } = useI18n();
  const toast = useToast();
  const rowRef = useRef<HTMLTableRowElement>(null);
  const primary = splitPath(model.primary_file);
  const shardNames = model.files.map((f) => splitPath(f).name);
  const displayedFiles = shardNames.slice(0, 4);
  const extraFiles = shardNames.length - displayedFiles.length;

  useEffect(() => {
    if (highlighted) {
      rowRef.current?.scrollIntoView({ block: "center", behavior: "smooth" });
    }
  }, [highlighted]);

  const copyWithToast = async (text: string, successMsg: string) => {
    const ok = await copyText(text);
    toast(ok ? "success" : "error", ok ? successMsg : t("复制失败，请手动选择文本复制"));
  };

  const searchModel = async () => {
    try {
      await api.openExternalUrl(modelSearchUrl(model.name));
      toast("info", t("已在浏览器中搜索模型「{name}」", { name: model.name }));
    } catch (err) {
      toast("error", errText(err));
    }
  };

  const running = activeState === "running" || activeState === "starting";

  return (
    <tr
      ref={rowRef}
      className={cx(
        "model-row align-top transition-colors hover:bg-slate-50/60",
        highlighted && "model-row-highlight",
      )}
    >
      {/* Model */}
      <td className="px-4 py-3.5 align-top">
        <button
          type="button"
          onClick={() => void copyWithToast(model.name, t("已复制模型名称：{name}", { name: model.name }))}
          data-tooltip={t("点击复制模型名称")}
          className="group/name block max-w-full break-all rounded text-left text-[13.5px] font-semibold leading-5 text-slate-900 transition-colors hover:text-indigo-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/40"
        >
          {model.name}
          <Copy className="ml-1 inline h-3 w-3 align-[-2px] text-slate-300 opacity-0 transition group-hover/name:text-indigo-400 group-hover/name:opacity-100" />
        </button>
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500">
          <span
            data-tooltip={model.ctx_size_auto ? `${t("自动上下文长度（推荐）")} · ${t("根据模型原生上下文、KV 缓存估算与当前可用显存/内存自动选择，兼顾主流 Agent 需求与资源安全")}` : t("上下文长度 --ctx-size")}
            className="cursor-default rounded-md bg-slate-100 px-1.5 py-0.5 font-mono tabular-nums transition-colors hover:bg-slate-200/80"
          >
            ctx {model.ctx_size}{model.ctx_size_auto ? ` · ${t("自动")}` : ""}
          </span>
          <span
            data-tooltip={
              model.n_gpu_layers < 0
                ? t("GPU 卸载层数 --n-gpu-layers（auto：不传该参数，由 llama.cpp 自动决定）")
                : t("GPU 卸载层数 --n-gpu-layers")
            }
            className="cursor-default rounded-md bg-slate-100 px-1.5 py-0.5 font-mono tabular-nums transition-colors hover:bg-slate-200/80"
          >
            ngl {formatNgl(model.n_gpu_layers)}
          </span>
          {hasCpuMoeArg(model.extra_args) && (
            <span
              data-tooltip={t("MoE 专家权重保留在 CPU（--n-cpu-moe）。模型体积大于显存时的默认启动方式，避免 --n-gpu-layers 999 导致显存不足")}
              className="cursor-default rounded-md bg-sky-50 px-1.5 py-0.5 font-mono text-sky-700 ring-1 ring-inset ring-sky-200/80 transition-colors hover:bg-sky-100/80"
            >
              n-cpu-moe
            </span>
          )}
          <span
            data-tooltip={t("最大生成长度 --n-predict（-1 表示不限制）")}
            className="cursor-default rounded-md bg-slate-100 px-1.5 py-0.5 font-mono tabular-nums transition-colors hover:bg-slate-200/80"
          >
            np {model.n_predict < 0 ? "-1" : model.n_predict}
          </span>
          {model.is_moe && (
            <span
              data-tooltip={
                t("MoE 架构{p}", { p: model.architecture ? `（${model.architecture}）` : "" }) +
                (model.expert_count ? t(" · {expert_count} 个专家", { expert_count: model.expert_count }) : "")
              }
              className="cursor-default rounded-md bg-sky-50 px-1.5 py-0.5 font-mono text-sky-700 ring-1 ring-inset ring-sky-200/80 transition-colors hover:bg-sky-100/80"
            >
              MoE
            </span>
          )}
          {model.recommended && (
            <button
              type="button"
              onClick={onEdit}
              data-tooltip={t("推荐模型 · 点击打开编辑模型参数")}
              className="inline-flex items-center rounded-full align-top leading-none transition hover:scale-[1.05] hover:ring-2 hover:ring-indigo-300/70 hover:ring-offset-0 active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/40"
            >
              <Badge tone="indigo">{t("推荐")}</Badge>
            </button>
          )}
          {activeState === "running" && (
            <Badge tone="emerald">
              <Dot tone="emerald" pulse />
              {t("运行中")}</Badge>
          )}
          {activeState === "starting" && (
            <Badge tone="amber">
              <Dot tone="amber" pulse />
              {t("启动中")}</Badge>
          )}
          {activeState === "stopping" && <Badge tone="amber">{t("停止中")}</Badge>}
          {activeState === "failed" && <Badge tone="rose">{t("启动失败")}</Badge>}
        </div>
      </td>

      {/* Quantization */}
      <td className="whitespace-nowrap px-4 py-3.5 align-top">
        {model.quantization ? (
          <button
            type="button"
            onClick={() => void searchModel()}
            data-tooltip={t("点击在浏览器中搜索模型「{name}」", { name: model.name })}
            className="inline-flex items-center rounded-full align-top leading-none transition hover:scale-[1.05] hover:ring-2 hover:ring-violet-300/70 hover:ring-offset-0 active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500/50"
          >
            <Badge tone="violet">{model.quantization}</Badge>
          </button>
        ) : (
          <span data-tooltip={t("文件名中未识别到量化标记")} className="cursor-default text-xs text-slate-400">
            —
          </span>
        )}
      </td>

      {/* Files */}
      <td className="px-4 py-3.5 align-top">
        <button
          type="button"
          onClick={() => void copyWithToast(primary.dir, t("已复制目录：{dir}", { dir: primary.dir }))}
          data-tooltip={t("点击复制该目录")}
          className="block max-w-full truncate rounded text-left text-[11.5px] text-slate-700 underline-offset-2 transition-colors hover:text-indigo-600 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/40"
        >
          {primary.dir}
        </button>
        <div className="mt-1 space-y-0.5">
          {displayedFiles.map((name, idx) => (
            <button
              key={idx}
              type="button"
              onClick={() => void copyWithToast(primary.dir, t("已复制目录：{dir}", { dir: primary.dir }))}
              data-tooltip={t("点击复制所在目录{p}", { p: model.files[idx] })}
              className="flex w-full items-center gap-1.5 rounded-md px-1 py-0.5 text-left text-[12px] leading-4 text-slate-900 transition-colors hover:bg-slate-100 hover:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/40"
            >
              <FileStack className="h-3 w-3 shrink-0 text-slate-600" />
              <span className="truncate font-mono">{name}</span>
              {idx === 0 && model.shard_count > 1 && (
                <span className="shrink-0 rounded bg-sky-50 px-1 py-px text-[10px] font-medium text-sky-700 ring-1 ring-inset ring-sky-200">
                  {t("主文件")}</span>
              )}
            </button>
          ))}
          {extraFiles > 0 && (
            <div className="pl-[18px] text-[11px] text-slate-700" data-tooltip={model.files.join("\n")}>
              {t("…其余 {extraFiles}个分片", { extraFiles: extraFiles })}</div>
          )}
        </div>
      </td>

      {/* Size */}
      <td className="whitespace-nowrap px-4 py-3.5 text-left align-top">
        <button
          type="button"
          onClick={onReveal}
          data-tooltip={t("点击在资源管理器中显示该文件")}
          className="group/size block rounded text-left transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/40"
        >
          <span className="block text-[13px] font-semibold tabular-nums text-slate-800 transition-colors group-hover/size:text-indigo-700">
            {formatBytes(model.size_bytes)}
          </span>
          {model.shard_count > 1 && (
            <span className="mt-1 block text-[11px] text-slate-400">{t("{shard_count}片合计", { shard_count: model.shard_count })}</span>
          )}
        </button>
      </td>

      {/* Actions */}
      <td className="whitespace-nowrap px-4 py-3 text-left align-top">
        <div className="inline-flex items-center gap-0.5">
          <IconAction title={running ? t("重新启动（打开启动配置）") : t("启动此模型")} onClick={onStart} tone="primary">
            <Play className="h-4 w-4" />
          </IconAction>
          <IconAction title={t("在资源管理器中显示")} onClick={onReveal}>
            <FolderOpen className="h-4 w-4" />
          </IconAction>
          <IconAction title={t("编辑参数")} onClick={onEdit}>
            <PencilLine className="h-4 w-4" />
          </IconAction>
          <IconAction title={t("从模型库移除")} onClick={onDelete} danger>
            <Trash2 className="h-4 w-4" />
          </IconAction>
        </div>
      </td>
    </tr>
  );
}

function IconAction({
  title,
  onClick,
  danger,
  tone,
  children,
}: {
  title: string;
  onClick: () => void;
  danger?: boolean;
  tone?: "primary";
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      data-tooltip={title}
      aria-label={title}
      onClick={onClick}
      className={cx(
        "rounded-lg p-2 transition-all active:scale-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/40",
        danger
          ? "text-slate-400 hover:bg-rose-50 hover:text-rose-600"
          : tone === "primary"
            ? "text-indigo-500 hover:bg-indigo-50 hover:text-indigo-700"
            : "text-slate-400 hover:bg-slate-100 hover:text-slate-700",
      )}
    >
      {children}
    </button>
  );
}
