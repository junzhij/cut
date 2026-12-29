import { HardDrives, Laptop, Terminal } from "@phosphor-icons/react";
import type { DesktopConnectionStatus } from "@cut/shared";
import { useDesktopState, useIsDesktop } from "../../lib/desktopBridge";
import { useI18n } from "../../lib/i18n";
import { useUiStore } from "../../stores/uiStore";

interface WorkstationStatusPillProps {
  compact?: boolean;
  className?: string;
}

function getStatusColor(status: DesktopConnectionStatus | undefined): string {
  switch (status) {
    case "connected":
      return "var(--cut-accent-green)";
    case "starting":
    case "connecting":
    case "reconnecting":
      return "var(--cut-accent-amber)";
    case "error":
    case "stopped":
      return "var(--cut-accent-red)";
    default:
      return "var(--cut-text-tertiary)";
  }
}

export function WorkstationStatusPill({
  compact = false,
  className = "",
}: WorkstationStatusPillProps) {
  const { l } = useI18n();
  const isDesktop = useIsDesktop();
  const runtime = useDesktopState();
  const setWorkstationCenterOpen = useUiStore((s) => s.setWorkstationCenterOpen);

  if (!isDesktop) return null;

  const profile = runtime?.activeProfile;
  const status = runtime?.connectionStatus;
  const dotColor = getStatusColor(status);
  const isPending =
    status === "starting" || status === "connecting" || status === "reconnecting";

  const ModeIcon =
    profile?.mode === "ssh"
      ? Terminal
      : profile?.mode === "remote"
        ? HardDrives
        : Laptop;

  const profileName = profile?.name ?? l("本机引擎 (Mac)", "Local Engine");
  const modeLabel =
    profile?.mode === "ssh"
      ? "SSH"
      : profile?.mode === "remote"
        ? l("远程", "Remote")
        : l("本地", "Local");

  const statusText =
    status === "connected"
      ? l("已连接", "Connected")
      : status === "reconnecting"
        ? l("重连中", "Reconnecting")
        : status === "starting" || status === "connecting"
          ? l("连接中", "Connecting")
          : status === "error"
            ? l("连接异常", "Error")
            : l("已停止", "Stopped");

  const showLatency =
    status === "connected" && typeof runtime?.latencyMs === "number" && runtime.latencyMs >= 0;

  return (
    <button
      type="button"
      data-testid="workstation-status-pill"
      onClick={() => setWorkstationCenterOpen(true)}
      title={`${profileName} · ${modeLabel} · ${statusText}${
        showLatency ? ` (${runtime.latencyMs}ms)` : ""
      } — ${l("点击打开工作站连接中心", "Open Workstation Center")}`}
      className={`cut-titlebar-nodrag inline-flex items-center gap-1.5 rounded-md transition-colors hover:opacity-90 shrink-0 whitespace-nowrap ${
        compact ? "h-6 px-1.5 text-[11px] max-w-[168px]" : "h-7 px-2 text-[11.5px] max-w-[240px]"
      } ${className}`}
      style={{
        background: "var(--cut-bg)",
        border: "1px solid var(--cut-border)",
        color: "var(--cut-text)",
      }}
    >
      <span
        className={`w-1.5 h-1.5 rounded-full shrink-0 ${isPending ? "cut-pulse-dot" : ""}`}
        style={{ background: dotColor }}
      />
      <ModeIcon
        size={compact ? 12 : 13}
        className="shrink-0"
        style={{ color: "var(--cut-text-secondary)" }}
      />
      <span
        className="truncate font-medium"
        style={{ color: "var(--cut-heading)" }}
      >
        {profileName}
      </span>
      {showLatency ? (
        <span
          className={`cut-mono text-[10px] shrink-0 ${compact ? "cut-header-compact-label" : ""}`}
          style={{ color: "var(--cut-text-tertiary)" }}
        >
          {runtime.latencyMs}ms
        </span>
      ) : (
        <span
          className={`cut-mono text-[10px] shrink-0 ${compact ? "cut-header-compact-label" : ""}`}
          style={{ color: "var(--cut-text-tertiary)" }}
        >
          {status === "connected" ? modeLabel : statusText}
        </span>
      )}
    </button>
  );
}
