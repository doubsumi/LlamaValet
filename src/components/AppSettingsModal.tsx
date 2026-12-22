import { useEffect, useState } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { getVersion } from "@tauri-apps/api/app";
import { Copy, ExternalLink, FolderOpen, Globe2, HardDrive, Image as ImageIcon, Info, Languages, Loader2, Settings, Trash2 } from "lucide-react";
import { Button, Switch, cx } from "./ui";
import { useToast } from "./toast";
import { fileToDataUrl, type BackgroundSettings } from "../lib/background";
import { api, errText, type StorageLocations } from "../lib/api";
import { copyText } from "../lib/clipboard";
import { useI18n, type Lang, type TranslationKey } from "../lib/i18n";
import { BrandMark } from "./BrandMark";

const ABOUT_URL = "https://notos.space";
const AUTHOR = "南黎之风";

type Tab = "language" | "storage" | "about";

const TABS: { key: Tab; label: TranslationKey; icon: typeof Languages }[] = [
  { key: "language", label: "外观与语言", icon: Languages },
  { key: "storage", label: "存储位置", icon: HardDrive },
  { key: "about", label: "关于", icon: Info },
];

/**
 * Application-level settings, opened from the sidebar gear button.
 *
 * Distinct from the Configuration page (llama-server / proxy / scan roots): this panel only
 * holds app preferences that never touch the backend config — interface language, the custom
 * background image with its opacity, and the About box.
 */
export function AppSettingsModal({
  open,
  onClose,
  background,
  onBackgroundChange,
}: {
  open: boolean;
  onClose: () => void;
  background: BackgroundSettings;
  onBackgroundChange: (next: BackgroundSettings) => void;
}) {
  const { lang, setLang, t } = useI18n();
  const toast = useToast();
  const [tab, setTab] = useState<Tab>("language");
  const [picking, setPicking] = useState(false);
  const [version, setVersion] = useState("0.1.0");
  const [storage, setStorage] = useState<StorageLocations | null>(null);
  const [storageError, setStorageError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    void getVersion()
      .then(setVersion)
      .catch(() => {});
  }, [open]);

  useEffect(() => {
    if (!open) return;
    let alive = true;
    api
      .getStorageLocations()
      .then((data) => {
        if (!alive) return;
        setStorage(data);
        setStorageError(null);
      })
      .catch((err) => {
        if (alive) setStorageError(errText(err));
      });
    return () => {
      alive = false;
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  const chooseImage = async () => {
    try {
      const picked = await openDialog({
        multiple: false,
        directory: false,
        title: t("选择背景图片"),
        filters: [{ name: t("图片"), extensions: ["png", "jpg", "jpeg", "webp", "gif", "bmp"] }],
      });
      if (typeof picked !== "string") return;
      setPicking(true);
      const dataUrl = await fileToDataUrl(picked);
      onBackgroundChange({ ...background, image: dataUrl, enabled: true });
      toast("success", t("背景图片已应用"));
    } catch (err) {
      toast("error", t("背景设置失败") + "：" + errText(err));
    } finally {
      setPicking(false);
    }
  };

  const clearImage = () => {
    onBackgroundChange({ ...background, image: null, enabled: false });
    toast("info", t("已恢复默认背景"));
  };

  const openWebsite = async () => {
    try {
      await api.openExternalUrl(ABOUT_URL);
      toast("info", t("已在浏览器打开作者网站"));
    } catch (err) {
      toast("error", errText(err));
    }
  };

  const copyPath = async (path: string) => {
    const ok = await copyText(path);
    toast(ok ? "success" : "error", ok ? t("已复制路径") : t("复制失败，请手动选择路径"));
  };

  const langOptions: { value: Lang; label: string; hint: string }[] = [
    { value: "zh", label: t("中文"), hint: t("简体中文") },
    { value: "en", label: "English", hint: "English (US)" },
  ];

  const storageRows = storage
    ? [
        {
          key: "data",
          label: t("用户数据目录"),
          desc: t("配置、模型登记、统计与 log/recommendation 数据"),
          path: storage.data_dir,
        },
        { key: "logs", label: t("日志目录"), desc: t("每次启动 llama-server 的日志文件"), path: storage.logs_dir },
        {
          key: "webview",
          label: t("WebView2 用户数据"),
          desc: t("界面缓存、语言偏好与自定义背景图（localStorage）"),
          path: storage.webview_dir,
        },
        {
          key: "install",
          label: t("程序安装目录"),
          desc: t("应用可执行文件与卸载程序（由安装程序管理）"),
          path: storage.install_dir,
        },
      ]
    : [];

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4 backdrop-blur-[2px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        className="animate-modal-in flex h-[520px] max-h-[88vh] w-full max-w-[760px] overflow-hidden rounded-2xl bg-white shadow-2xl shadow-slate-900/20 ring-1 ring-slate-900/5"
      >
        {/* Left rail */}
        <aside className="flex w-[212px] shrink-0 flex-col border-r border-slate-100 bg-slate-50/70 p-3">
          <div className="flex items-center gap-2 px-2 pb-3 pt-1.5">
            <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-indigo-50 text-indigo-600">
              <Settings className="h-4 w-4" />
            </span>
            <span className="text-[13.5px] font-semibold text-slate-900">{t("应用设置")}</span>
          </div>
          <nav className="flex flex-col gap-1">
            {TABS.map((item) => {
              const Icon = item.icon;
              const active = tab === item.key;
              return (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => setTab(item.key)}
                  className={cx(
                    "flex items-center gap-2.5 rounded-xl px-3 py-2 text-left text-[13px] font-medium transition-colors",
                    "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400/50",
                    active
                      ? "bg-white text-indigo-700 shadow-[0_1px_2px_rgba(15,23,42,0.06)] ring-1 ring-slate-200/70"
                      : "text-slate-500 hover:bg-white/70 hover:text-slate-800",
                  )}
                >
                  <Icon className={cx("h-4 w-4 shrink-0", active ? "text-indigo-500" : "text-slate-400")} />
                  {t(item.label)}
                </button>
              );
            })}
          </nav>
          <div className="mt-auto px-2 pb-1 text-[11px] leading-4 text-slate-400">
            {t("应用偏好与关于信息，仅保存在本机。")}
          </div>
        </aside>

        {/* Content */}
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="app-scroll min-h-0 flex-1 overflow-y-auto px-7 py-6">
            {tab === "language" && (
              <div className="space-y-7">
                <section>
                  <h3 className="text-[15px] font-semibold text-slate-900">{t("界面语言")}</h3>
                  <p className="mt-1 text-[12px] leading-5 text-slate-500">
                    {t("首次启动会跟随系统默认语言，切换后立即生效并记住选择。")}
                  </p>
                  <div className="app-scroll mt-4 max-h-[196px] overflow-y-auto pr-1">
                    <div className="grid grid-cols-2 gap-3">
                      {langOptions.map((opt) => {
                        const active = lang === opt.value;
                        return (
                          <button
                            key={opt.value}
                            type="button"
                            onClick={() => setLang(opt.value)}
                            className={cx(
                              "group relative flex items-center gap-3 rounded-xl border px-4 py-3.5 text-left transition active:scale-[0.99]",
                              "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400/50",
                              active
                                ? "border-indigo-300 bg-indigo-50/70 ring-1 ring-indigo-200"
                                : "border-slate-200 bg-white hover:border-indigo-200 hover:bg-indigo-50/30",
                            )}
                          >
                            <span
                              className={cx(
                                "flex h-4 w-4 shrink-0 items-center justify-center rounded-full border transition",
                                active ? "border-indigo-600 bg-indigo-600" : "border-slate-300 group-hover:border-indigo-300",
                              )}
                            >
                              {active && <span className="h-1.5 w-1.5 rounded-full bg-white" />}
                            </span>
                            <span className="min-w-0">
                              <span className="block text-[13.5px] font-medium text-slate-800">{opt.label}</span>
                              <span className="block text-[11px] text-slate-500">{opt.hint}</span>
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </section>

                <section className="border-t border-slate-100 pt-6">
                  <div className="flex items-start justify-between gap-4">
                    <div className="min-w-0">
                      <h3 className="text-[15px] font-semibold text-slate-900">{t("自定义背景")}</h3>
                      <p className="mt-1 text-[12px] leading-5 text-slate-500">
                        {t("支持的格式：PNG / JPG / WEBP / GIF。请选择尺寸适中的图片。")}
                      </p>
                    </div>
                    <Switch
                      checked={background.enabled}
                      disabled={!background.image}
                      onChange={(v) => onBackgroundChange({ ...background, enabled: v })}
                      label={t("启用自定义背景图")}
                    />
                  </div>

                  <div className="relative mt-4 h-[148px] overflow-hidden rounded-xl border border-slate-200 bg-slate-100">
                    {background.image ? (
                      <>
                        <div
                          className="absolute inset-0 bg-cover bg-center"
                          style={{ backgroundImage: `url(${background.image})`, opacity: background.opacity / 100 }}
                        />
                        <div className="absolute inset-x-0 bottom-0 flex items-center justify-between gap-2 bg-gradient-to-t from-slate-900/55 to-transparent px-3 py-2">
                          <span className="text-[11.5px] font-medium text-white/90">{t("背景透明度")}</span>
                          <span className="font-mono text-[11.5px] tabular-nums text-white/90">{background.opacity}%</span>
                        </div>
                      </>
                    ) : (
                      <button
                        type="button"
                        onClick={() => void chooseImage()}
                        disabled={picking}
                        data-tooltip={t("点击选择背景图片")}
                        className="group flex h-full w-full flex-col items-center justify-center gap-1.5 text-slate-400 transition hover:bg-slate-200/60 hover:text-slate-600 active:scale-[0.99] disabled:cursor-wait disabled:opacity-70"
                      >
                        {picking ? (
                          <Loader2 className="h-5 w-5 animate-spin" />
                        ) : (
                          <ImageIcon className="h-5 w-5 transition group-hover:scale-110" />
                        )}
                        <span className="text-[12px] font-medium">{t("尚未选择背景图片")}</span>
                        <span className="text-[11px] text-slate-400 group-hover:text-slate-500">
                          {t("点击选择背景图片")}
                        </span>
                      </button>
                    )}
                  </div>

                  {background.image && (
                    <input
                      type="range"
                      min={0}
                      max={100}
                      value={background.opacity}
                      onChange={(e) => onBackgroundChange({ ...background, opacity: Number(e.target.value) })}
                      className="mt-3 w-full accent-indigo-600"
                      aria-label={t("背景透明度")}
                    />
                  )}

                  <div className="mt-4 flex flex-wrap items-center gap-2">
                    <Button
                      variant="secondary"
                      size="sm"
                      icon={picking ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ImageIcon className="h-3.5 w-3.5" />}
                      loading={picking}
                      onClick={() => void chooseImage()}
                    >
                      {t("选择图片…")}
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      icon={<Trash2 className="h-3.5 w-3.5" />}
                      disabled={!background.image}
                      onClick={clearImage}
                    >
                      {t("清除")}
                    </Button>
                    <span className="ml-auto text-[11px] text-slate-400">{t("图片仅在本机显示，不会被上传。")}</span>
                  </div>
                </section>
              </div>
            )}

            {tab === "storage" && (
              <section>
                <h3 className="text-[15px] font-semibold text-slate-900">{t("存储位置与卸载清理")}</h3>
                <p className="mt-1 text-[12px] leading-5 text-slate-500">
                  {t("下面列出应用在安装与使用过程中会创建、修改或占用的目录；点击路径可复制。")}
                </p>

                {storageError && (
                  <div className="mt-3 rounded-xl border border-rose-200 bg-rose-50/70 px-4 py-3 text-[12px] leading-5 text-rose-700">
                    {storageError}
                  </div>
                )}

                {!storage && !storageError && (
                  <div className="mt-4 flex items-center gap-2 text-[12px] text-slate-500">
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-indigo-500" /> {t("正在读取存储位置…")}
                  </div>
                )}

                {storageRows.length > 0 && (
                  <ul className="mt-4 space-y-2">
                    {storageRows.map((row) => (
                      <li key={row.key} className="rounded-xl border border-slate-200 bg-slate-50/60 px-4 py-3">
                        <div className="flex items-start gap-3">
                          <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-white text-indigo-600 ring-1 ring-slate-200/70">
                            {row.key === "logs" ? <FolderOpen className="h-4 w-4" /> : <HardDrive className="h-4 w-4" />}
                          </span>
                          <div className="min-w-0 flex-1">
                            <div className="text-[12.5px] font-medium text-slate-800">{row.label}</div>
                            <div className="mt-0.5 text-[11.5px] leading-4 text-slate-500">{row.desc}</div>
                            <button
                              type="button"
                              onClick={() => void copyPath(row.path)}
                              data-tooltip={t("点击复制路径")}
                              className="mt-1.5 flex w-full items-start gap-1.5 rounded text-left transition-colors hover:text-indigo-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400/50"
                            >
                              <span className="min-w-0 flex-1 break-all font-mono text-[11.5px] leading-4 text-slate-700">{row.path}</span>
                              <Copy className="mt-0.5 h-3 w-3 shrink-0 text-slate-400" />
                            </button>
                          </div>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}

                <div className="mt-4 rounded-xl border border-amber-200/70 bg-amber-50/50 px-4 py-3 text-[12px] leading-5 text-amber-800">
                  <div className="font-medium">{t("卸载时的清理行为")}</div>
                  <p className="mt-1">
                    {t("卸载时会询问是否一并清理用户数据：选择“是”会一并删除用户数据目录、日志、WebView2 用户数据，并尝试移除局域网防火墙规则（组 LlamaValet）；选择“否”只删除程序本体并保留用户数据。程序安装目录由卸载程序自动删除。")}
                  </p>
                </div>
              </section>
            )}

            {tab === "about" && (
              <section>
                <div className="flex items-center gap-3.5 rounded-xl border border-slate-200 bg-gradient-to-br from-indigo-50/60 to-violet-50/40 px-4 py-4">
                  <BrandMark className="h-12 w-12 shrink-0 shadow-lg shadow-slate-900/15" />
                  <div className="min-w-0 flex-1">
                    <div className="text-[16px] font-semibold tracking-tight text-slate-900">LlamaValet</div>
                    <div className="mt-0.5 text-[12px] text-slate-500">{t("LlamaValet — 本地大模型管理台")}</div>
                    <div className="mt-0.5 text-[11.5px] text-slate-400">{t("干净、绿色、克制、简洁优雅。")}</div>
                  </div>
                </div>

                <dl className="mt-4 overflow-hidden rounded-xl border border-slate-200">
                  <AboutRow label={t("作者")} value={AUTHOR} />
                  <AboutRow label={t("版本")} value={`v${version}`} mono />
                  <div className="flex items-center justify-between gap-3 px-4 py-3">
                    <dt className="text-[12.5px] text-slate-500">{t("网址")}</dt>
                    <dd className="min-w-0">
                      <button
                        type="button"
                        onClick={() => void openWebsite()}
                        data-tooltip={t("在浏览器中打开")}
                        className="inline-flex items-center gap-1.5 break-all font-mono text-[12.5px] text-indigo-600 transition hover:text-indigo-700 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400/50"
                      >
                        <Globe2 className="h-3.5 w-3.5 shrink-0" />
                        {ABOUT_URL}
                        <ExternalLink className="h-3 w-3 shrink-0" />
                      </button>
                    </dd>
                  </div>
                </dl>
              </section>
            )}
          </div>

          <div className="flex items-center justify-end border-t border-slate-100 bg-slate-50/70 px-7 py-3.5">
            <Button variant="primary" size="sm" onClick={onClose}>
              {t("完成")}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}

function AboutRow({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="flex items-center justify-between gap-3 px-4 py-3">
      <dt className="text-[12.5px] text-slate-500">{label}</dt>
      <dd className={cx("text-[12.5px] font-medium text-slate-800", mono && "font-mono tabular-nums")}>{value}</dd>
    </div>
  );
}
