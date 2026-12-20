import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from "react";
import { AlertTriangle, CheckCircle2, Info, X } from "lucide-react";
import { cx } from "./ui";
import { useI18n } from "../lib/i18n";

type ToastTone = "success" | "error" | "info";

interface ToastItem {
  id: number;
  tone: ToastTone;
  message: string;
}

type PushToast = (tone: ToastTone, message: string) => void;

const ToastContext = createContext<PushToast>(() => {});

export function useToast(): PushToast {
  return useContext(ToastContext);
}

const toneStyles: Record<ToastTone, { box: string; icon: ReactNode }> = {
  success: {
    box: "border-emerald-200 bg-white text-slate-700",
    icon: <CheckCircle2 className="h-[18px] w-[18px] shrink-0 text-emerald-500" />,
  },
  error: {
    box: "border-rose-200 bg-white text-slate-700",
    icon: <AlertTriangle className="h-[18px] w-[18px] shrink-0 text-rose-500" />,
  },
  info: {
    box: "border-slate-200 bg-white text-slate-700",
    icon: <Info className="h-[18px] w-[18px] shrink-0 text-indigo-500" />,
  },
};

export function ToastProvider({ children }: { children: ReactNode }) {
  const { t } = useI18n();
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const seq = useRef(0);

  const dismiss = useCallback((id: number) => {
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const push = useCallback<PushToast>(
    (tone, message) => {
      const id = ++seq.current;
      setToasts((prev) => [...prev.slice(-3), { id, tone, message }]);
      window.setTimeout(() => dismiss(id), tone === "error" ? 6500 : 3800);
    },
    [dismiss],
  );

  const value = useMemo(() => push, [push]);

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div className="pointer-events-none fixed bottom-5 right-5 z-[60] flex w-[360px] max-w-[calc(100vw-2.5rem)] flex-col gap-2">
        {toasts.map((item) => (
          <div
            key={item.id}
            className={cx(
              "animate-toast-in pointer-events-auto flex items-start gap-2.5 rounded-xl border px-3.5 py-3 text-[13px] leading-5 shadow-lg shadow-slate-900/10",
              toneStyles[item.tone].box,
            )}
          >
            {toneStyles[item.tone].icon}
            <div className="min-w-0 flex-1 break-words">{item.message}</div>
            <button
              type="button"
              onClick={() => dismiss(item.id)}
              className="-mr-1 rounded p-0.5 text-slate-400 transition hover:bg-slate-100 hover:text-slate-600"
              aria-label={t("关闭通知")}
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}
