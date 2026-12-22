import { useCallback, useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Sidebar, type PageKey } from "./components/Sidebar";
import { ToastProvider, useToast } from "./components/toast";
import { TooltipLayer } from "./components/Tooltip";
import { TitleBar } from "./components/TitleBar";
import { OnboardingModal } from "./components/OnboardingModal";
import { AppSettingsModal } from "./components/AppSettingsModal";
import { CloseDownloadModal, type CloseDownloadStage } from "./components/CloseDownloadModal";
import { DownloadDock } from "./components/DownloadDock";
import { Dashboard } from "./pages/Dashboard";
import { ModelsPage } from "./pages/ModelsPage";
import { SessionsPage } from "./pages/SessionsPage";
import { SettingsPage } from "./pages/SettingsPage";
import { api, errText, type OnboardingStatus } from "./lib/api";
import { applyTheme, readTheme, type Theme } from "./lib/theme";
import { readBackground, saveBackground, surfaceTokens, type BackgroundSettings } from "./lib/background";
import { I18nProvider, useI18n } from "./lib/i18n";
import { isActiveDownloadJob, useDownloadJobs } from "./lib/useDownloadJobs";

function Shell() {
  const { t } = useI18n();
  const toast = useToast();
  const downloadJobs = useDownloadJobs();
  const activeDownloadJobs = downloadJobs.filter(isActiveDownloadJob);
  const [closeStage, setCloseStage] = useState<CloseDownloadStage | null>(null);
  const [closeBusy, setCloseBusy] = useState(false);
  const [page, setPage] = useState<PageKey>("dashboard");
  const [theme, setTheme] = useState<Theme>(() => readTheme());
  const [background, setBackground] = useState<BackgroundSettings>(() => readBackground());
  const [appSettingsOpen, setAppSettingsOpen] = useState(false);
  const modelsQuery = useQuery({ queryKey: ["models"], queryFn: api.listModels });

  // ---- M7 onboarding: consume the silent background detection result ----
  const [onboarding, setOnboarding] = useState<OnboardingStatus | null>(null);
  const [onboardingDismissed, setOnboardingDismissed] = useState(false);
  // Manual open from the Configuration page (shows the guide even after "Later").
  const [guideOpen, setGuideOpen] = useState(false);
  // Onboarding modal hidden (not unmounted) because it was closed while a download was running;
  // a bottom-right DownloadDock keeps showing progress and restores the modal on click.
  const [guideHidden, setGuideHidden] = useState(false);

  // True when the guidance modal was open and everything just became ready: keep it open
  // to show the success banner + "开始使用" button instead of closing abruptly.
  const [onboardingJustReady, setOnboardingJustReady] = useState(false);
  const announcedRef = useRef<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    let timer: number | null = null;
    // The detection starts with the app; subscribe to the pushed result AND poll the cached
    // status until it is available, so neither timing race (event before listener, or query
    // before the background check finishes) can drop the result.
    const poll = (attempt: number) => {
      void api
        .getOnboardingStatus()
        .then((status) => {
          if (cancelled) return;
          if (status) {
            setOnboarding(status);
            return;
          }
          if (attempt < 50) timer = window.setTimeout(() => poll(attempt + 1), 400);
        })
        .catch(() => {
          if (!cancelled && attempt < 50) timer = window.setTimeout(() => poll(attempt + 1), 600);
        });
    };
    poll(0);
    const unlisten = listen<OnboardingStatus>("onboarding-result", (event) => {
      if (!cancelled) setOnboarding(event.payload);
    });
    return () => {
      cancelled = true;
      if (timer !== null) window.clearTimeout(timer);
      void unlisten.then((fn) => fn());
    };
  }, []);

  // Announce once when silent detection auto-configured the environment completely.
  useEffect(() => {
    if (!onboarding || announcedRef.current === onboarding.checked_at) return;
    announcedRef.current = onboarding.checked_at;
    if (
      !onboarding.needs_setup &&
      (onboarding.llama_server.auto_configured || onboarding.models.auto_registered > 0)
    ) {
      const parts: string[] = [];
      if (onboarding.llama_server.auto_configured) parts.push(t("已自动配置 llama-server"));
      if (onboarding.models.auto_registered > 0) {
        parts.push(t("已自动登记 {auto_registered} 个模型", { auto_registered: onboarding.models.auto_registered }));
      }
      toast("success", t("{join}，可以直接开始使用", { join: parts.join(t("，")) }));
    }
  }, [onboarding, toast, t]);

  const refreshOnboarding = useCallback(async (): Promise<OnboardingStatus | null> => {
    try {
      const fresh = await api.detectOnboarding();
      if (!fresh.needs_setup && onboarding?.needs_setup && !onboardingDismissed) {
        setOnboardingJustReady(true);
      }
      if (fresh.needs_setup) setOnboardingJustReady(false);
      setOnboarding(fresh);
      return fresh;
    } catch (err) {
      toast("error", t("重新检测失败：{errText}", { errText: errText(err) }));
      return null;
    }
  }, [toast, onboarding, onboardingDismissed]);

  useEffect(() => {
    applyTheme(theme);
  }, [theme]);

  const changeBackground = (next: BackgroundSettings) => {
    setBackground(next);
    if (!saveBackground(next)) {
      toast("error", t("{t}：图片可能过大，请选择尺寸更小的图片", { t: t("背景图片保存失败") }));
    }
  };

  const activeDownloadRef = useRef(activeDownloadJobs);
  activeDownloadRef.current = activeDownloadJobs;

  // Intercept window close while downloads are running: ask whether to keep downloading in the
  // background (minimize) or stop downloads & exit (then ask about incomplete files).
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void getCurrentWindow()
      .onCloseRequested((event) => {
        if (disposed) return;
        if (activeDownloadRef.current.length === 0) return;
        event.preventDefault();
        setCloseBusy(false);
        setCloseStage("ask");
      })
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  // If downloads finish naturally while the close prompt is open, honor the close request.
  useEffect(() => {
    if (closeStage === null || closeBusy) return;
    if (activeDownloadJobs.length > 0) return;
    setCloseStage(null);
    void api.exitApp();
  }, [closeStage, closeBusy, activeDownloadJobs.length]);

  const closeKeepDownloading = async () => {
    setCloseStage(null);
    try {
      await getCurrentWindow().minimize();
      toast("info", t("已最小化窗口，下载在后台继续；点击任务栏图标可随时查看进度。"));
    } catch (err) {
      toast("error", t("最小化窗口失败：{errText}", { errText: errText(err) }));
    }
  };

  const closeStopAndExit = async (deletePartials: boolean) => {
    setCloseBusy(true);
    try {
      await api.stopAllDownloads(deletePartials);
      await api.exitApp();
    } catch (err) {
      setCloseBusy(false);
      setCloseStage("ask");
      toast("error", t("停止下载失败：{errText}", { errText: errText(err) }));
    }
  };

  const openGuide = useCallback(async () => {
    setGuideHidden(false);
    setGuideOpen(true);
    setOnboardingDismissed(false);
    await refreshOnboarding();
  }, [refreshOnboarding]);

  const showOnboarding = Boolean(
    onboarding &&
      !guideHidden &&
      (guideOpen || (!onboardingDismissed && (onboarding.needs_setup || onboardingJustReady))),
  );
  // Incomplete onboarding (no llama-server environment or no GGUF models) keeps the bottom-right
  // dock visible even after closing the modal, so the user can always reopen the guide.
  const setupIncomplete = Boolean(onboarding?.needs_setup);
  const showDock = !showOnboarding && (guideHidden || setupIncomplete);
  const closeOnboarding = (downloading = false) => {
    // Closing the guide while a download is running keeps the modal mounted but hidden, so the
    // download continues silently and the exact state can be restored from the bottom-right dock.
    if (downloading || activeDownloadRef.current.length > 0) {
      setGuideHidden(true);
      return;
    }
    setGuideOpen(false);
    setOnboardingDismissed(true);
    setOnboardingJustReady(false);
    setGuideHidden(false);
  };

  return (
    <div
      className="relative flex h-full flex-col overflow-hidden"
      style={surfaceTokens(theme, background) as React.CSSProperties}
    >
      {/* Custom background image — covers the WHOLE window, including the title bar.
          Sits behind every surface; those surfaces go translucent as the image strengthens. */}
      {background.enabled && background.image && (
        <div
          className="pointer-events-none absolute inset-0 z-0 bg-cover bg-center"
          style={{ backgroundImage: `url(${background.image})`, opacity: background.opacity / 100 }}
        />
      )}
      <div className="relative z-10 flex h-full flex-col">
        {/* Custom, seamless title bar — full window width, never overlapped by the sidebar */}
        <TitleBar />
        <div className="flex min-h-0 flex-1">
          <Sidebar
            page={page}
            onNavigate={setPage}
            modelCount={modelsQuery.data?.length ?? 0}
            theme={theme}
            onToggleTheme={() => setTheme((prev) => (prev === "dark" ? "light" : "dark"))}
            onOpenAppSettings={() => setAppSettingsOpen(true)}
          />
          <main className="chrome-surface min-w-0 flex-1">
            {/* Page surface fills the remaining window area edge-to-edge.
                Top corners and bottom-left corner are rounded (bottom-right stays square
                against the window edge); the layer behind them is `chrome-surface`,
                identical to the sidebar and title bar, so the rounded corners reveal
                exactly the same colour/opacity as those chrome surfaces. */}
            <div className="panel-surface app-scroll page-root h-full overflow-y-auto rounded-t-2xl rounded-bl-2xl">
              <div className="mx-auto w-full max-w-[1440px] px-7 py-5">
                {page === "dashboard" && <Dashboard onNavigate={setPage} isActive={page === "dashboard"} />}
                {page === "models" && <ModelsPage onNavigate={setPage} isActive={page === "models"} />}
                {page === "sessions" && <SessionsPage isActive={page === "sessions"} />}
                {page === "settings" && (
                <SettingsPage
                  isActive={page === "settings"}
                  onboarding={onboarding}
                  onRefreshOnboarding={refreshOnboarding}
                  onOpenGuide={() => void openGuide()}
                />
                )}
              </div>
            </div>
          </main>
        </div>
      </div>
      {onboarding && (showOnboarding || guideHidden) && (
        <div className={showOnboarding ? "" : "hidden"}>
          <OnboardingModal
            status={onboarding}
            onRefresh={refreshOnboarding}
            onClose={closeOnboarding}
          />
        </div>
      )}
      {showDock && (
        <DownloadDock
          jobs={downloadJobs}
          setupIncomplete={setupIncomplete}
          onRestore={() => void openGuide()}
        />
      )}
      <AppSettingsModal
        open={appSettingsOpen}
        onClose={() => setAppSettingsOpen(false)}
        background={background}
        onBackgroundChange={changeBackground}
      />
      {closeStage && (
        <CloseDownloadModal
          stage={closeStage}
          activeCount={activeDownloadJobs.length}
          busy={closeBusy}
          onCancel={() => setCloseStage(null)}
          onBackground={() => void closeKeepDownloading()}
          onStopAndExit={() => setCloseStage("partials")}
          onBack={() => setCloseStage("ask")}
          onExit={(deletePartials) => void closeStopAndExit(deletePartials)}
        />
      )}
    </div>
  );
}

export default function App() {
  return (
    <ToastProvider>
      <I18nProvider>
        <Shell />
        <TooltipLayer />
      </I18nProvider>
    </ToastProvider>
  );
}
