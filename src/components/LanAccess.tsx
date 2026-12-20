import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Globe, Loader2, ShieldAlert, ShieldCheck } from "lucide-react";
import { api, errText } from "../lib/api";
import { usePageLive } from "../lib/usePageLive";
import { useToast } from "./toast";
import { Button, Modal, cx } from "./ui";
import { t, useI18n } from "../lib/i18n";

/**
 * Shared LAN access controller (M5): reads `get_lan_access_status`, exposes first-enable
 * confirmation, enable/disable (UAC via backend) and firewall rule repair.
 * Must only be used from the currently active page (polling pauses when not viewed/focused).
 */
export function useLanAccess(isActive: boolean) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const live = usePageLive(isActive);
  const statusQuery = useQuery({
    queryKey: ["lanStatus"],
    queryFn: api.getLanAccessStatus,
    enabled: isActive,
    // Backend caches the PowerShell firewall query for 20s, so a slow poll is cheap.
    refetchInterval: live ? 15000 : false,
  });
  const [pending, setPending] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);

  const apply = async (next: boolean) => {
    if (pending) return;
    setPending(true);
    try {
      await api.setLanAccess(next);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["lanStatus"] }),
        queryClient.invalidateQueries({ queryKey: ["config"] }),
        queryClient.invalidateQueries({ queryKey: ["proxyStatus"] }),
      ]);
      toast(
        "success",
        next
          ? t("局域网访问已开启（无 API Key 保护，请注意网络安全）")
          : t("局域网访问已关闭，防火墙规则已移除"),
      );
    } catch (err) {
      toast("error", errText(err));
      void queryClient.invalidateQueries({ queryKey: ["lanStatus"] });
    } finally {
      setPending(false);
      setConfirmOpen(false);
    }
  };

  const status = statusQuery.data ?? null;
  const enabled = status?.enabled ?? false;

  return {
    status,
    enabled,
    pending,
    confirmOpen,
    /** First enable: open the security confirmation modal (no UAC yet). */
    requestEnable: () => {
      if (!pending) setConfirmOpen(true);
    },
    cancelConfirm: () => {
      if (!pending) setConfirmOpen(false);
    },
    /** Confirmed enable: keep the modal open (pending state visible) until UAC finishes. */
    confirmEnable: () => {
      if (pending) return;
      void apply(true);
    },
    /** Disable immediately (removes the firewall rule, UAC when a rule exists). */
    disable: () => {
      if (!pending) void apply(false);
    },
    /** Re-apply the firewall rule while enabled and the rule is missing / port mismatched. */
    fixRule: () => {
      if (!pending) void apply(true);
    },
  };
}

export function LanWarningBanner({
  enabled,
  pending,
  lanBaseUrl,
  onDisable,
  className,
}: {
  enabled: boolean;
  pending: boolean;
  lanBaseUrl?: string | null;
  onDisable: () => void;
  className?: string;
}) {
  const { t } = useI18n();
  if (!enabled) return null;
  return (
    <div
      role="alert"
      className={cx(
        "flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-amber-300/80 bg-amber-50 px-4 py-2.5 text-[12.5px] leading-5 text-amber-900",
        className,
      )}
    >
      <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600" />
      <div className="min-w-0 flex-1">
        <span className="font-semibold">{t("局域网访问已开启（无 API Key 保护），仅建议在可信网络使用。")}</span>
        {lanBaseUrl && (
          <span className="ml-1.5 text-amber-800/85">
            {t("局域网 Agent 可访问")}{" "}<span className="font-mono text-[11.5px] text-amber-900">{lanBaseUrl}</span>
          </span>
        )}
      </div>
      <button
        type="button"
        onClick={onDisable}
        disabled={pending}
        data-tooltip={t("关闭局域网访问并移除防火墙规则（本次运行未获得管理员授权时会触发 UAC）")}
        className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-lg border border-amber-300 bg-white/80 px-2.5 text-[12px] font-medium text-amber-800 transition hover:bg-white active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-60"
      >
        {pending && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
        {t("关闭局域网")}</button>
    </div>
  );
}

export function LanAccessConfirmModal({
  open,
  pending,
  port,
  ruleName,
  onCancel,
  onConfirm,
}: {
  open: boolean;
  pending: boolean;
  port: number;
  ruleName: string;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const { t } = useI18n();
  return (
    <Modal
      open={open}
      onClose={() => {
        if (!pending) onCancel();
      }}
      title={t("开启局域网访问")}
      subtitle={t("允许同一局域网内的其他设备通过代理端口访问全部已登记模型。")}
      icon={<Globe className="h-[18px] w-[18px]" />}
      size="md"
      footer={
        <>
          <Button variant="ghost" disabled={pending} onClick={onCancel}>
            {t("取消")}</Button>
          <Button variant="primary" loading={pending} icon={<ShieldCheck className="h-4 w-4" />} onClick={onConfirm}>
            {t("确认开启")}</Button>
        </>
      }
    >
      <div className="space-y-4 text-[13px] leading-6 text-slate-600">
        <div className="rounded-xl border border-amber-200 bg-amber-50/80 px-4 py-3.5">
          <div className="flex items-center gap-2 text-[13px] font-semibold text-amber-800">
            <ShieldAlert className="h-4 w-4" />
            {t("安全风险：无 API Key 保护")}</div>
          <p className="mt-1.5 text-[12.5px] leading-5 text-amber-800/90">
            {t("开启后，同一局域网内任何能访问本机端口的设备都可以直接调用模型，无需任何密钥。 请仅在家庭、实验室等可信网络使用；在公共 Wi-Fi 下请保持关闭。")}</p>
        </div>
        <ul className="space-y-1.5 text-[12.5px] leading-5 text-slate-600">
          <li>
            {t("• 将创建 Windows 防火墙入站规则")}{" "}<span className="font-mono text-[12px] text-slate-800">{ruleName}</span>{t("：允许专用网络（Private）访问 TCP")}{" "}<span className="font-mono text-[12px] text-slate-800">{port}</span>。
          </li>
          <li>{t("• 系统会弹出管理员授权（UAC）窗口，需要确认或输入管理员凭据；取消则不会开启。")}</li>
          <li>{t("• 授权成功后本次运行内会复用一个隐藏的提权助手：之后的关闭、改端口、修复规则都不会再弹 UAC，退出应用后自动失效。")}</li>
          <li>{t("• 代理只开放这一个端口，llama-server 本身（127.0.0.1:8080）不会暴露到局域网。")}</li>
          <li>{t("• 可随时在 Dashboard 或设置页关闭，关闭时会移除该防火墙规则。")}</li>
        </ul>
        {pending && (
          <div className="flex items-center gap-2 rounded-xl border border-indigo-200 bg-indigo-50/70 px-3.5 py-2.5 text-[12.5px] leading-5 text-indigo-700">
            <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
            {t("正在等待管理员授权，请在系统 UAC 弹窗中完成确认…")}</div>
        )}
      </div>
    </Modal>
  );
}
