import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowRight, FileStack, Loader2, Play, Search } from "lucide-react";
import { Badge, cx, inputClass } from "./ui";
import type { ModelEntry } from "../lib/api";
import { formatBytes, formatNgl, hasCpuMoeArg } from "../lib/format";
import { useI18n } from "../lib/i18n";

const MENU_WIDTH = 400;

/**
 * Dashboard quick-start dropdown (portal positioned under / above its trigger).
 * Lists every registered model; selecting one starts it directly with the model's
 * registered default parameters (no navigation to the Models page, no config modal).
 */
export function QuickStartMenu({
  open,
  anchor,
  models,
  activeModelId,
  startingModelId,
  onClose,
  onSelect,
  onGoModels,
}: {
  open: boolean;
  anchor: HTMLElement | null;
  models: ModelEntry[];
  /** Model id of the currently running / starting instance (if any). */
  activeModelId: string | null;
  /** Model id being started by this quick-start action (shows spinner, locks items). */
  startingModelId: string | null;
  onClose: () => void;
  onSelect: (model: ModelEntry) => void;
  onGoModels: () => void;
}) {
  const { t } = useI18n();
  const [query, setQuery] = useState("");
  const [style, setStyle] = useState<{ left: number; width: number; top?: number; bottom?: number; maxHeight: number } | null>(
    null,
  );
  const menuRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // Reset the search box and focus it whenever the menu opens.
  useEffect(() => {
    if (!open) return;
    setQuery("");
    const timer = window.setTimeout(() => inputRef.current?.focus(), 0);
    return () => window.clearTimeout(timer);
  }, [open]);

  // Anchor the portal menu to the trigger; flip above when there is little space below.
  useEffect(() => {
    if (!open || !anchor) {
      setStyle(null);
      return;
    }
    const update = () => {
      const r = anchor.getBoundingClientRect();
      const width = Math.min(MENU_WIDTH, window.innerWidth - 16);
      const left = Math.min(Math.max(8, r.left), Math.max(8, window.innerWidth - width - 8));
      const spaceBelow = window.innerHeight - r.bottom - 8;
      const spaceAbove = r.top - 8;
      const placeAbove = spaceBelow < 260 && spaceAbove > spaceBelow;
      const maxHeight = Math.max(180, Math.min(640, (placeAbove ? spaceAbove : spaceBelow) - 6));
      setStyle(
        placeAbove
          ? { left, width, bottom: window.innerHeight - r.top + 6, maxHeight }
          : { left, width, top: r.bottom + 6, maxHeight },
      );
    };
    update();
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    return () => {
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
    };
  }, [open, anchor]);

  // Close on outside click / Escape / window blur.
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (menuRef.current?.contains(target)) return;
      if (anchor?.contains(target)) return;
      onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
        anchor?.focus();
      }
    };
    document.addEventListener("mousedown", onPointerDown, true);
    window.addEventListener("keydown", onKey);
    window.addEventListener("blur", onClose);
    return () => {
      document.removeEventListener("mousedown", onPointerDown, true);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("blur", onClose);
    };
  }, [open, anchor, onClose]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return models;
    return models.filter((m) => {
      const haystack = `${m.name} ${m.display_name ?? ""} ${m.quantization ?? ""}`.toLowerCase();
      return haystack.includes(q);
    });
  }, [models, query]);

  if (!open || !anchor || !style) return null;

  return createPortal(
    <div
      ref={menuRef}
      role="menu"
      aria-label={t("快捷启动模型")}
      style={style}
      className="fixed z-[55] flex flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl shadow-slate-900/15 ring-1 ring-slate-900/5"
    >
      <div className="border-b border-slate-100 px-4 pb-3 pt-3.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[13px] font-semibold text-slate-900">{t("快捷启动")}</span>
          <span className="text-[11px] text-slate-400">{t("使用各模型登记的默认参数")}</span>
        </div>
        <label className="relative mt-2.5 block">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("搜索模型名称 / 量化…")}
            spellCheck={false}
            className={cx(inputClass, "h-8 pl-8 text-[12.5px]")}
          />
        </label>
      </div>

      <div className="app-scroll min-h-0 flex-1 overflow-y-auto p-1.5">
        {models.length === 0 ? (
          <div className="px-3 py-5 text-center text-xs leading-5 text-slate-500">
            {t("模型库为空。请先到「模型」页扫描本地目录或手动添加 GGUF 模型。")}</div>
        ) : filtered.length === 0 ? (
          <div className="px-3 py-5 text-center text-xs text-slate-500">{t("没有匹配「{trim}」的模型", { trim: query.trim() })}</div>
        ) : (
          <ul className="space-y-1">
            {filtered.map((m) => {
  const { t } = useI18n();
              const current = m.id === activeModelId;
              const starting = m.id === startingModelId;
              return (
                <li key={m.id}>
                  <button
                    type="button"
                    role="menuitem"
                    disabled={Boolean(startingModelId) || current}
                    data-tooltip={
                      current
                        ? t("当前正在运行此模型")
                        : starting
                          ? t("正在启动「{name}」…", { name: m.name })
                          : t("使用默认参数启动「{name}」", { name: m.name })
                    }
                    onClick={() => onSelect(m)}
                    className={cx(
                      "group flex w-full items-center gap-2.5 rounded-xl px-2.5 py-1.5 text-left transition",
                      "hover:bg-indigo-50/60 active:bg-indigo-50",
                      "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/40",
                      "disabled:cursor-not-allowed disabled:opacity-60",
                      current && "bg-emerald-50/50",
                    )}
                  >
                    <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-white text-indigo-500 ring-1 ring-slate-200">
                      <FileStack className="h-3.5 w-3.5" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-1.5">
                        <span className="truncate text-[13px] font-medium text-slate-800">{m.name}</span>
                        {m.quantization ? (
                          <Badge tone="violet" className="shrink-0">
                            {m.quantization}
                          </Badge>
                        ) : (
                          <Badge tone="slate" className="shrink-0">
                            {t("未知量化")}</Badge>
                        )}
                      </span>
                      <span className="mt-0.5 flex items-center gap-1.5 text-[11px] tabular-nums text-slate-500">
                        <span>{formatBytes(m.size_bytes)}</span>
                        <span className="text-slate-300">·</span>
                        <span>ctx {m.ctx_size}</span>
                        <span className="text-slate-300">·</span>
                        <span>{hasCpuMoeArg(m.extra_args) ? "n-cpu-moe" : `ngl ${formatNgl(m.n_gpu_layers)}`}</span>
                        {m.is_moe && <Badge tone="sky">MoE</Badge>}
                      </span>
                    </span>
                    {starting ? (
                      <span className="flex shrink-0 items-center gap-1 text-[11px] font-medium text-indigo-600">
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        {t("启动中")}</span>
                    ) : current ? (
                      <span className="shrink-0 rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-medium text-emerald-700">
                        {t("运行中")}</span>
                    ) : (
                      <Play className="h-3.5 w-3.5 shrink-0 text-slate-300 transition group-hover:text-indigo-500" />
                    )}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <div className="flex items-center justify-between gap-2 border-t border-slate-100 bg-slate-50/60 px-4 py-2.5 text-[11.5px] text-slate-500">
        <span className="min-w-0 truncate">{t("选中即用默认参数启动，替换当前实例")}</span>
        <button
          type="button"
          onClick={onGoModels}
          className="inline-flex shrink-0 items-center gap-1 rounded font-medium text-indigo-600 transition hover:text-indigo-700 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/40"
        >
          {t("管理模型")}<ArrowRight className="h-3 w-3" />
        </button>
      </div>
    </div>,
    document.body,
  );
}
