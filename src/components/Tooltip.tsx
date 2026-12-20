import { useEffect, useLayoutEffect, useRef, useState } from "react";

interface TipState {
  text: string;
  rect: DOMRect;
}

/**
 * Global custom tooltip layer (GUI design principles §4):
 * any element with a `data-tooltip="..."` attribute gets a styled, app-consistent tooltip on hover,
 * replacing native `title` tooltips (which render as OS-styled rectangles).
 *
 * Usage: mount once inside the app root; then write `<span data-tooltip="提示文字">…</span>`.
 */
export function TooltipLayer() {
  const [tip, setTip] = useState<TipState | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const tipRef = useRef<HTMLDivElement>(null);
  const activeRef = useRef<HTMLElement | null>(null);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    const clearTimer = () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };

    const hide = () => {
      clearTimer();
      activeRef.current = null;
      setTip(null);
      setPos(null);
    };

    const onOver = (e: MouseEvent) => {
      const raw = e.target as Element | null;
      const target = (raw && typeof raw.closest === "function" ? raw.closest("[data-tooltip]") : null) as HTMLElement | null;
      if (!target) return;
      if (target === activeRef.current) return; // moving inside the same trigger
      hide();
      const text = target.getAttribute("data-tooltip") ?? "";
      if (!text.trim()) return;
      activeRef.current = target;
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        if (!target.isConnected) return;
        setTip({ text, rect: target.getBoundingClientRect() });
      }, 260);
    };

    const onOut = (e: MouseEvent) => {
      const target = activeRef.current;
      if (!target) return;
      const related = e.relatedTarget as Node | null;
      if (related && target.contains(related)) return;
      hide();
    };

    const onDown = () => hide();
    const onScroll = () => hide();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") hide();
    };

    document.addEventListener("mouseover", onOver, true);
    document.addEventListener("mouseout", onOut, true);
    document.addEventListener("mousedown", onDown, true);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("blur", hide);
    return () => {
      clearTimer();
      document.removeEventListener("mouseover", onOver, true);
      document.removeEventListener("mouseout", onOut, true);
      document.removeEventListener("mousedown", onDown, true);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("blur", hide);
    };
  }, []);

  useLayoutEffect(() => {
    if (!tip || !tipRef.current) {
      setPos(null);
      return;
    }
    const { width, height } = tipRef.current.getBoundingClientRect();
    const margin = 8;
    const gap = 8;
    const cx = tip.rect.left + tip.rect.width / 2;
    const left = Math.min(Math.max(cx - width / 2, margin), Math.max(margin, window.innerWidth - width - margin));
    let top = tip.rect.top - height - gap;
    if (top < margin) top = tip.rect.bottom + gap;
    if (top + height > window.innerHeight - margin) top = Math.max(margin, window.innerHeight - height - margin);
    setPos({ left, top });
  }, [tip]);

  if (!tip) return null;

  return (
    <div
      ref={tipRef}
      role="tooltip"
      className="animate-tooltip-in pointer-events-none fixed z-[300] max-w-[300px] whitespace-pre-line break-words rounded-lg bg-slate-900/95 px-2.5 py-1.5 text-[11.5px] font-medium leading-4 text-slate-50 shadow-lg shadow-slate-950/25 ring-1 ring-white/10 backdrop-blur-sm"
      style={{ left: pos?.left ?? -9999, top: pos?.top ?? -9999 }}
    >
      {tip.text}
    </div>
  );
}
