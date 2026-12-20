import { useEffect, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Copy, Minus, Square, X } from "lucide-react";
import { cx } from "./ui";
import { useI18n } from "../lib/i18n";

function WindowButton({
  label,
  onClick,
  danger = false,
  children,
}: {
  label: string;
  onClick: () => void;
  danger?: boolean;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      data-tooltip={label}
      onClick={onClick}
      className={cx(
        "chrome-btn flex h-full w-[46px] items-center justify-center transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-indigo-400/60",
        danger && "chrome-btn-danger",
      )}
    >
      {children}
    </button>
  );
}

/** Custom window title bar: one single full-width surface, horizontally complete.
 *  Uses the shared chrome colour system, so the sidebar never overlaps or splits it. */
export function TitleBar() {
  const { t } = useI18n();
  const appWindow = getCurrentWindow();
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    let alive = true;
    void appWindow.isMaximized().then((v) => {
      if (alive) setMaximized(v);
    });
    let unlisten: (() => void) | undefined;
    void appWindow
      .onResized(() => {
        void appWindow.isMaximized().then((v) => {
          if (alive) setMaximized(v);
        });
      })
      .then((fn) => {
        if (!alive) {
          fn();
          return;
        }
        unlisten = fn;
      });
    return () => {
      alive = false;
      unlisten?.();
    };
  }, [appWindow]);

  const toggleMaximize = () =>
    void appWindow.toggleMaximize().then(() => {
      void appWindow.isMaximized().then(setMaximized);
    });

  return (
    <div className="chrome-surface relative flex h-9 w-full shrink-0 select-none">
      {/* Drag layer covers the entire bar; double-click toggles maximize. */}
      <div data-tauri-drag-region className="absolute inset-0 z-0" onDoubleClick={toggleMaximize} />
      <div className="pointer-events-none relative z-10 flex flex-1 items-center justify-end">
        <div className="pointer-events-auto flex h-full items-stretch">
          <WindowButton label={t("最小化")} onClick={() => void appWindow.minimize()}>
            <Minus className="h-3.5 w-3.5" />
          </WindowButton>
          <WindowButton label={maximized ? t("还原") : t("最大化")} onClick={toggleMaximize}>
            {maximized ? <Copy className="h-3 w-3" /> : <Square className="h-3 w-3" />}
          </WindowButton>
          <WindowButton label={t("关闭")} onClick={() => void appWindow.close()} danger>
            <X className="h-3.5 w-3.5" />
          </WindowButton>
        </div>
      </div>
    </div>
  );
}
