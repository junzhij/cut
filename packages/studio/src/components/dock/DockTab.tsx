import { useCallback, useSyncExternalStore } from "react";
import {
  Aperture,
  BracketsCurly,
  ChartBarHorizontal,
  Code,
  FilmSlate,
  Image,
  Layout,
  Monitor,
  Presentation,
  SlidersHorizontal,
  SquaresFour,
  Stack,
  X,
  type Icon,
} from "@phosphor-icons/react";
import type { IDockviewPanelHeaderProps } from "dockview-react";
import { isPanelId, type PanelId } from "./panelRegistry";
import {
  getPanelTitle,
  STUDIO_PANEL_TITLES_EN,
  STUDIO_PANEL_TITLES_ZH,
  useStudioLocale,
} from "../../i18n/studioLocale";
import { translateStudioText } from "../../i18n/studioZhDictionary";

const TAB_ICONS: Record<PanelId, Icon> = {
  preview: Monitor,
  timeline: ChartBarHorizontal,
  compositions: Layout,
  assets: Image,
  code: Code,
  catalog: SquaresFour,
  design: SlidersHorizontal,
  layers: Stack,
  renders: FilmSlate,
  variables: BracketsCurly,
  slideshow: Presentation,
  motionBlur: Aperture,
};

/**
 * A dock tab. dock.css shows the type icon and close glyph on the shown tab only, keyed on
 * dockview's own tab class, so they swap in the frame the tab changes rather than a render later.
 */
export function DockTab({ api }: IDockviewPanelHeaderProps) {
  const locale = useStudioLocale();
  const subscribe = useCallback(
    (onChange: () => void) => {
      const subscription = api.onDidTitleChange(onChange);
      return () => subscription.dispose();
    },
    [api],
  );
  const rawTitle = useSyncExternalStore(subscribe, () => api.title ?? "");
  let title = rawTitle;
  if (isPanelId(api.id)) {
    const isDefaultTitle =
      !rawTitle ||
      rawTitle === STUDIO_PANEL_TITLES_EN[api.id] ||
      rawTitle === STUDIO_PANEL_TITLES_ZH[api.id];
    if (isDefaultTitle) {
      title = getPanelTitle(api.id, locale);
    } else if (locale === "zh-CN") {
      title = translateStudioText(rawTitle);
    }
  } else if (locale === "zh-CN" && rawTitle) {
    title = translateStudioText(rawTitle);
  }
  const TypeIcon = isPanelId(api.id) ? TAB_ICONS[api.id] : null;
  return (
    <div className="hf-dock-tab">
      {TypeIcon ? <TypeIcon className="hf-dock-tab-icon" size={14} aria-hidden /> : null}
      <span className="hf-dock-tab-label">{title}</span>
      {/* Same shape as dockview's own close control: a tab cannot hold a focusable button. */}
      <div
        role="button"
        tabIndex={-1}
        aria-label={locale === "zh-CN" ? `关闭${title}` : `Close ${title}`}
        className="hf-dock-tab-close"
        onPointerDown={(event) => event.stopPropagation()}
        onClick={(event) => {
          event.stopPropagation();
          api.close();
        }}
      >
        <X size={12} aria-hidden />
      </div>
    </div>
  );
}
