import type { ActiveAppViewContext } from "@cut/shared";
import { GlobeHemisphereWest, X } from "@phosphor-icons/react";
import { useI18n } from "../../lib/i18n";
import { useAppAgentActivity } from "../../stores/appSessionStore";
import { AgentControlsBar } from "./AgentControlsBar";
import { ConversationThread } from "./ConversationThread";
import { RichComposer } from "./RichComposer";

export interface AppProducerPaneProps {
  appViewContext?: ActiveAppViewContext | null;
  onOpenProject?: (projectId: string) => void;
  showHeader?: boolean;
  headerTitle?: string;
  hideEmptyStarters?: boolean;
  onClose?: () => void;
  testId?: string;
}

export function AppProducerPane({
  appViewContext = null,
  onOpenProject,
  showHeader = false,
  headerTitle,
  hideEmptyStarters = false,
  onClose,
  testId,
}: AppProducerPaneProps) {
  const { l } = useI18n();
  const activity = useAppAgentActivity();

  return (
    <div
      data-testid={testId}
      className="flex-1 min-h-0 flex flex-col overflow-hidden"
      style={{ background: "var(--cut-surface)" }}
    >
      {showHeader && (
        <div
          className="h-9 px-3 flex items-center justify-between gap-2 shrink-0"
          style={{
            background: "var(--cut-surface2)",
            borderBottom: "1px solid var(--cut-border)",
          }}
        >
          <div className="flex items-center gap-1.5 min-w-0">
            <GlobeHemisphereWest
              size={14}
              weight="fill"
              className="shrink-0"
              style={{ color: "var(--cut-accent-blue)" }}
            />
            <span
              className="text-[12px] font-semibold truncate"
              style={{ color: "var(--cut-heading)" }}
            >
              {headerTitle ?? l("总制片智能体", "App Producer")}
            </span>
            {activity.isBusy && (
              <span
                className="w-1.5 h-1.5 rounded-full cut-pulse-dot shrink-0"
                style={{
                  background: activity.needsApproval
                    ? "var(--cut-accent-amber)"
                    : "var(--cut-accent-green)",
                }}
              />
            )}
          </div>
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              aria-label={l("收起总制片侧栏", "Close App Producer sidebar")}
              className="cut-btn-ghost h-6 w-6 inline-flex items-center justify-center shrink-0"
            >
              <X size={13} />
            </button>
          )}
        </div>
      )}

      <AgentControlsBar scope="app" />
      <ConversationThread
        scope="app"
        hideEmptyStarters={hideEmptyStarters}
        onOpenProject={onOpenProject}
      />
      <RichComposer scope="app" appViewContext={appViewContext} />
    </div>
  );
}
