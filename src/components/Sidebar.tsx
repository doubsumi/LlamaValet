import { Boxes, LayoutDashboard, MessagesSquare, Moon, Settings, SlidersHorizontal, Sun, type LucideIcon } from "lucide-react";
import { cx } from "./ui";
import type { Theme } from "../lib/theme";
import { useI18n, type TranslationKey } from "../lib/i18n";

export type PageKey = "dashboard" | "models" | "sessions" | "settings";

interface NavItem {
  key: PageKey;
  /** Translation key of the nav label (the Chinese source string). */
  label: TranslationKey;
  icon: LucideIcon;
}

const NAV_ITEMS: NavItem[] = [
  { key: "dashboard", label: "Dashboard", icon: LayoutDashboard },
  { key: "models", label: "模型", icon: Boxes },
  { key: "sessions", label: "会话", icon: MessagesSquare },
  { key: "settings", label: "配置", icon: SlidersHorizontal },
];

export function Sidebar({
  page,
  onNavigate,
  modelCount,
  theme,
  onToggleTheme,
  onOpenAppSettings,
}: {
  page: PageKey;
  onNavigate: (page: PageKey) => void;
  modelCount: number;
  theme: Theme;
  onToggleTheme: () => void;
  onOpenAppSettings: () => void;
}) {
  const { t } = useI18n();
  const darkHint = theme === "dark" ? t("切换到日间模式") : t("切换到夜间模式");

  return (
    <aside className="chrome-surface flex h-full w-[232px] shrink-0 flex-col">
      {/* Brand */}
      <div className="flex items-center gap-3 px-5 pb-5 pt-6">
        <div className="flex h-9 w-9 items-center justify-center rounded-[10px] bg-gradient-to-br from-indigo-500 to-violet-600 text-[13px] font-extrabold tracking-tight text-white shadow-lg shadow-indigo-950/50">
          LH
        </div>
        <div className="leading-tight">
          <div className="chrome-ink text-[15px] font-semibold tracking-tight">LlamaHerd</div>
          <div className="chrome-muted mt-0.5 text-[11px]">{t("本地模型 · 智能路由")}</div>
        </div>
      </div>

      {/* Navigation */}
      <nav className="mt-2 flex flex-col gap-1 px-3">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const active = page === item.key;
          const label = t(item.label);
          return (
            <button
              key={item.key}
              type="button"
              onClick={() => onNavigate(item.key)}
              data-tooltip={label}
              className={cx(
                "group relative flex items-center gap-3 rounded-xl px-3 py-2.5 text-[13.5px] font-medium transition-colors",
                "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400/50",
                active ? "chrome-wash-strong chrome-ink" : "chrome-muted chrome-hover chrome-hover-ink",
              )}
            >
              {active && (
                <span className="absolute left-0 top-1/2 h-5 w-[3px] -translate-y-1/2 rounded-r-full bg-gradient-to-b from-indigo-400 to-violet-400" />
              )}
              <Icon
                className={cx(
                  "h-[18px] w-[18px]",
                  active ? "chrome-accent" : "chrome-muted",
                )}
              />
              <span className="flex-1 text-left">{label}</span>
              {item.key === "models" && modelCount > 0 && (
                <span className="chrome-wash-strong chrome-muted rounded-full px-1.5 py-0.5 text-[10px] font-semibold">
                  {modelCount}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      <div className="flex-1" />

      {/* Bottom actions: app settings (icon only, leftmost) + theme toggle.
          Both are borderless icon buttons — no box, no ring, just the glyph. */}
      <div className="flex items-center justify-start gap-2 px-4 pb-3.5 pt-1">
        <button
          type="button"
          onClick={onOpenAppSettings}
          data-tooltip={t("打开应用设置：语言、背景与关于")}
          aria-label={t("应用设置")}
          className="chrome-muted chrome-hover-ink inline-flex h-8 w-8 items-center justify-center border-0 bg-transparent p-0 outline-none transition-colors active:scale-[0.94]"
        >
          <Settings className="h-[18px] w-[18px]" />
        </button>
        <button
          type="button"
          onClick={onToggleTheme}
          data-tooltip={darkHint}
          aria-label={darkHint}
          className="chrome-muted chrome-hover-ink inline-flex h-8 w-8 items-center justify-center border-0 bg-transparent p-0 outline-none transition-colors active:scale-[0.94]"
        >
          {theme === "dark" ? <Sun className="h-[18px] w-[18px]" /> : <Moon className="h-[18px] w-[18px]" />}
        </button>
      </div>
    </aside>
  );
}
