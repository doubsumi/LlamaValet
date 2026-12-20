import { useEffect, useState } from "react";

/**
 * True only while the owning page is the active page AND the app window is actually
 * being viewed (not minimized / hidden, and focused).
 *
 * Use it to gate React Query polling so background pages stop calling Tauri commands:
 *   const live = usePageLive(isActive);
 *   useQuery({ ..., enabled: isActive, refetchInterval: live ? 2000 : false });
 *
 * When the window is hidden or loses focus the interval is removed; once it regains
 * focus the interval is restored (and React Query's default refetch-on-focus fires).
 */
export function usePageLive(active: boolean): boolean {
  const [windowLive, setWindowLive] = useState(() =>
    typeof document === "undefined" ? true : !document.hidden && document.hasFocus(),
  );

  useEffect(() => {
    if (!active) return;
    const sync = () => setWindowLive(!document.hidden && document.hasFocus());
    const onBlur = () => setWindowLive(false);
    const onFocus = () => sync();
    const onVisibility = () => {
      if (document.hidden) setWindowLive(false);
      else sync();
    };
    sync();
    window.addEventListener("blur", onBlur);
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [active]);

  return active && windowLive;
}
