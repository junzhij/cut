import type { CutLocale } from "@cut/shared";
import { Translate } from "@phosphor-icons/react";
import { persistSettingsPreferences } from "../../lib/settingsSync";
import { useAuthStore } from "../../stores/authStore";
import { useUiStore } from "../../stores/uiStore";

interface LocaleToggleProps {
  compact?: boolean;
  className?: string;
}

export function LocaleToggle({ compact = false, className = "" }: LocaleToggleProps) {
  const locale = useUiStore((s) => s.locale);
  const setLocale = useUiStore((s) => s.setLocale);
  const authenticated = useAuthStore((s) => s.status?.authenticated ?? false);

  const isZh = locale === "zh-CN";

  const handleToggle = () => {
    const next: CutLocale = isZh ? "en" : "zh-CN";
    setLocale(next);
    if (authenticated) {
      void persistSettingsPreferences({ locale: next });
    }
  };

  return (
    <button
      type="button"
      data-testid="locale-toggle"
      data-locale={locale}
      onClick={handleToggle}
      title={isZh ? "切换为 English 界面" : "Switch to 简体中文 interface"}
      aria-label={isZh ? "切换界面语言为英文" : "Switch interface language to Chinese"}
      className={`cut-btn-ghost cut-locale-toggle ${compact ? "h-7 px-1.5 text-[11px]" : "h-8 px-2 text-[11.5px]"} cut-mono inline-flex items-center justify-center gap-1 whitespace-nowrap shrink-0 ${className}`}
    >
      <Translate size={compact ? 13 : 14} className="shrink-0" />
      <span className="inline-block min-w-[1.5em] text-center font-medium">
        {isZh ? "中" : "EN"}
      </span>
    </button>
  );
}
