import { useQuery } from "@tanstack/react-query";
import { Copy, FolderOpen, Terminal } from "lucide-react";
import { Badge, Button, Modal } from "./ui";
import { LogConsole } from "./LogConsole";
import { useToast } from "./toast";
import { api, errText, type ActiveInstance } from "../lib/api";
import { copyText } from "../lib/clipboard";
import { usePageLive } from "../lib/usePageLive";
import { useI18n } from "../lib/i18n";

const STATE_LABEL: Record<ActiveInstance["state"], { text: string; tone: "emerald" | "amber" | "rose" }> = {
  starting: { text: "Starting", tone: "amber" },
  running: { text: "Running", tone: "emerald" },
  stopping: { text: "Stopping", tone: "amber" },
  failed: { text: "Failed", tone: "rose" },
};

/** Live log-tail modal for the current llama-server instance (last 200 lines from the ring buffer). */
export function LogModal({
  open,
  onClose,
  instance,
}: {
  open: boolean;
  onClose: () => void;
  instance: ActiveInstance | null;
}) {
  const { t } = useI18n();
  const toast = useToast();
  const live = usePageLive(open && Boolean(instance));
  const logsQuery = useQuery({
    queryKey: ["active-logs", "modal"],
    queryFn: () => api.getActiveLogs(200),
    enabled: open && Boolean(instance),
    refetchInterval: live ? 800 : false,
  });
  const lines = logsQuery.data ?? [];

  const copyPath = async () => {
    if (!instance?.log_file) return;
    const ok = await copyText(instance.log_file);
    toast(ok ? "success" : "error", ok ? t("已复制日志文件路径") : t("复制失败，请手动选择路径"));
  };

  const openDir = async () => {
    if (!instance?.log_file) return;
    try {
      await api.revealPath(instance.log_file);
    } catch (err) {
      toast("error", errText(err));
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t("实时日志")}
      subtitle={
        instance
          ? t("{model_name} · 显示内存环形缓冲中最后 {length} 行（最多保留 200 行）", { model_name: instance.model_name, length: lines.length })
          : t("暂无活跃实例")
      }
      icon={<Terminal className="h-[18px] w-[18px]" />}
      size="lg"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t("关闭")}</Button>
          <Button variant="secondary" icon={<Copy className="h-4 w-4" />} onClick={() => void copyPath()} disabled={!instance}>
            {t("复制路径")}</Button>
          <Button variant="primary" icon={<FolderOpen className="h-4 w-4" />} onClick={() => void openDir()} disabled={!instance}>
            {t("打开所在目录")}</Button>
        </>
      }
    >
      {instance && (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={STATE_LABEL[instance.state].tone}>{STATE_LABEL[instance.state].text}</Badge>
            <span className="font-mono text-[12px] text-slate-600">PID {instance.pid}</span>
            <span className="text-slate-300">·</span>
            <span className="font-mono text-[12px] text-slate-600">127.0.0.1:{instance.port}</span>
            {instance.quantization && <Badge tone="violet">{instance.quantization}</Badge>}
          </div>
          <div className="mt-3 break-all rounded-xl border border-slate-200 bg-slate-50/70 px-4 py-2.5 font-mono text-[11.5px] leading-5 text-slate-600">
            {instance.log_file}
          </div>
          <LogConsole lines={lines} className="mt-4 h-[46vh] max-h-[460px] min-h-[220px]" />
        </>
      )}
    </Modal>
  );
}
