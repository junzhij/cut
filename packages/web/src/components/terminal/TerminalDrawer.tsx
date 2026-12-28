import { useEffect, useRef, useState } from "react";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import {
  AppWindow,
  ArrowsClockwise,
  ArrowsOutSimple,
  ArrowSquareOut,
  CaretDown,
  CaretUp,
  Eraser,
  TerminalWindow,
  X,
} from "@phosphor-icons/react";
import { useViewportMetrics } from "../../hooks/useViewportMetrics";
import { localizeServerError, useI18n } from "../../lib/i18n";
import { buildAuthenticatedWsUrl } from "../../lib/ws";
import { useUiStore } from "../../stores/uiStore";
import { ResizeSplitter } from "../workspace/ResizeSplitter";

interface TerminalDrawerProps {
  projectId: string;
  floating?: boolean;
  standalone?: boolean;
  onFloat?: () => void;
  onPopOut?: () => void;
}

export function TerminalDrawer({
  projectId,
  floating = false,
  standalone = false,
  onFloat,
  onPopOut,
}: TerminalDrawerProps) {
  const { l } = useI18n();
  const {
    terminalOpen,
    setTerminalOpen,
    terminalHeight,
    setTerminalHeight,
    terminalMinimized,
    toggleTerminalMinimized,
    setTerminalMinimized,
    theme,
  } = useUiStore();
  const vp = useViewportMetrics();

  const hostRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const wsRef = useRef<WebSocket | null>(null);

  const [connState, setConnState] = useState<"connecting" | "ready" | "closed" | "error">(
    "connecting",
  );
  const [cwdLabel, setCwdLabel] = useState<string>("");
  const [reconnectSeq, setReconnectSeq] = useState(0);

  const active = standalone || floating || terminalOpen;
  const isDocked = !standalone && !floating;
  const isMinimized = isDocked && terminalMinimized;

  // Dynamic small-px bottom height ceiling
  const effectiveDockedHeight = (() => {
    if (vp.isTinyHeight) {
      return Math.max(96, Math.min(terminalHeight, Math.min(148, Math.floor(vp.height * 0.30))));
    }
    if (vp.isCompactHeight) {
      return Math.max(110, Math.min(terminalHeight, Math.min(200, Math.floor(vp.height * 0.36))));
    }
    return Math.max(140, Math.min(terminalHeight, Math.floor(vp.height * 0.55)));
  })();

  const fontSize = vp.isCompactHeight || vp.isNarrow ? 11 : 12;

  useEffect(() => {
    if (!active || !hostRef.current) return;

    let disposed = false;
    setConnState("connecting");

    const term = new Terminal({
      cursorBlink: true,
      fontSize,
      lineHeight: 1.32,
      fontFamily: '"IBM Plex Mono", "SF Mono", "Fira Code", "PingFang SC", "Noto Sans SC", "Microsoft YaHei", monospace',
      theme:
        theme === "paper"
          ? {
              background: "#ffffff",
              foreground: "#1a1a1a",
              cursor: "#0a0a0a",
              selectionBackground: "rgba(0, 0, 0, 0.14)",
            }
          : {
              background: "#0a0a0a",
              foreground: "#e5e5e5",
              cursor: "#22c55e",
              selectionBackground: "rgba(255, 255, 255, 0.16)",
            },
    });

    const fitAddon = new FitAddon();
    term.loadAddon(fitAddon);
    term.open(hostRef.current);
    try {
      fitAddon.fit();
    } catch {
      // container may still be settling
    }

    termRef.current = term;
    fitRef.current = fitAddon;

    let pingTimer: number | null = null;
    const dataDisp = term.onData((data) => {
      const ws = wsRef.current;
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: "input", data }));
      }
    });

    const ro = new ResizeObserver(() => {
      if (disposed || !hostRef.current || hostRef.current.clientHeight < 20) return;
      try {
        fitAddon.fit();
        const ws = wsRef.current;
        if (ws && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: "resize", cols: term.cols, rows: term.rows }));
        }
      } catch {
        // ignore resize errors while hidden/minimized
      }
    });
    ro.observe(hostRef.current);

    void (async () => {
      try {
        const url = await buildAuthenticatedWsUrl(
          `/ws/terminal/${encodeURIComponent(projectId)}`,
          { cols: term.cols || 80, rows: term.rows || 24 },
        );
        if (disposed) return;

        const ws = new WebSocket(url);
        wsRef.current = ws;

        ws.onopen = () => {
          if (disposed) {
            ws.close(1000);
            return;
          }
          setConnState("ready");
          try {
            fitAddon.fit();
          } catch {
            // ignore
          }
          ws.send(JSON.stringify({ type: "resize", cols: term.cols, rows: term.rows }));
          pingTimer = window.setInterval(() => {
            if (ws.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify({ type: "ping", ts: Date.now() }));
            }
          }, 20_000);
        };

        ws.onmessage = (ev) => {
          if (disposed) return;
          try {
            const msg = JSON.parse(String(ev.data)) as {
              type: string;
              data?: string;
              cwd?: string;
              message?: string;
              code?: number;
            };
            if (msg.type === "output" && typeof msg.data === "string") {
              term.write(msg.data);
            } else if (msg.type === "ready") {
              setConnState("ready");
              if (msg.cwd) setCwdLabel(msg.cwd);
            } else if (msg.type === "exit") {
              setConnState("closed");
              const zh = useUiStore.getState().locale === "zh-CN";
              term.writeln(
                zh
                  ? `\r\n\x1b[90m[终端进程已退出，退出码 ${msg.code ?? 0}]\x1b[0m`
                  : `\r\n\x1b[90m[Process exited with code ${msg.code ?? 0}]\x1b[0m`,
              );
            } else if (msg.type === "error") {
              setConnState("error");
              const loc = useUiStore.getState().locale;
              const localizedMsg = msg.message
                ? localizeServerError(msg.message, loc)
                : loc === "zh-CN"
                  ? "终端发生错误"
                  : "Terminal error";
              term.writeln(`\r\n\x1b[31m${localizedMsg}\x1b[0m`);
            }
          } catch {
            // ignore malformed message
          }
        };

        ws.onclose = () => {
          if (pingTimer !== null) {
            window.clearInterval(pingTimer);
            pingTimer = null;
          }
          if (!disposed) {
            setConnState((prev) => (prev === "error" ? "error" : "closed"));
          }
        };
      } catch (err) {
        if (!disposed) {
          setConnState("error");
          const loc = useUiStore.getState().locale;
          const prefix = loc === "zh-CN" ? "终端连接失败：" : "Failed to connect terminal: ";
          const detail =
            err instanceof Error ? localizeServerError(err.message, loc) : String(err);
          term.writeln(`\r\n\x1b[31m${prefix}${detail}\x1b[0m`);
        }
      }
    })();

    return () => {
      disposed = true;
      ro.disconnect();
      dataDisp.dispose();
      if (pingTimer !== null) window.clearInterval(pingTimer);
      if (wsRef.current) {
        try {
          wsRef.current.close(1000);
        } catch {
          // ignore
        }
        wsRef.current = null;
      }
      term.dispose();
      termRef.current = null;
      fitRef.current = null;
    };
  }, [active, projectId, reconnectSeq]);

  // Dynamically update theme & fontSize without tearing down PTY WebSocket
  useEffect(() => {
    if (!termRef.current) return;
    termRef.current.options.fontSize = fontSize;
    termRef.current.options.theme =
      theme === "paper"
        ? {
            background: "#ffffff",
            foreground: "#1a1a1a",
            cursor: "#0a0a0a",
            selectionBackground: "rgba(0, 0, 0, 0.14)",
          }
        : {
            background: "#0a0a0a",
            foreground: "#e5e5e5",
            cursor: "#22c55e",
            selectionBackground: "rgba(255, 255, 255, 0.16)",
          };
    if (!isMinimized) {
      window.requestAnimationFrame(() => {
        try {
          fitRef.current?.fit();
        } catch {
          // ignore
        }
      });
    }
  }, [theme, fontSize, isMinimized]);

  if (!active) return null;

  const statusColor =
    connState === "ready"
      ? "var(--cut-accent-green)"
      : connState === "connecting"
        ? "var(--cut-accent-amber)"
        : "var(--cut-accent-red)";

  const handleToggleMaximize = () => {
    const targetMax = Math.max(240, Math.min(520, Math.floor(vp.height * 0.5)));
    if (isMinimized) {
      setTerminalMinimized(false);
    }
    setTerminalHeight(terminalHeight >= targetMax - 20 ? 220 : targetMax);
    window.requestAnimationFrame(() => {
      try {
        fitRef.current?.fit();
      } catch {
        // ignore
      }
    });
  };

  return (
    <div
      data-cut-web-ui="true"
      data-terminal-drawer="true"
      data-terminal-minimized={isMinimized ? "true" : "false"}
      className={`flex flex-col relative ${isDocked ? "shrink-0" : "h-full min-h-0 flex-1"}`}
      style={{
        ...(isDocked
          ? {
              height: isMinimized ? "28px" : `${effectiveDockedHeight}px`,
              borderTop: "1px solid var(--cut-border)",
            }
          : {}),
        background: theme === "paper" ? "#ffffff" : "#0a0a0a",
      }}
    >
      {/* Top Drag Resize Splitter (docked & expanded only) */}
      {isDocked && !isMinimized && (
        <ResizeSplitter
          orientation="horizontal"
          testId="splitter-terminal"
          onDelta={(dy) => setTerminalHeight(useUiStore.getState().terminalHeight - dy)}
          onReset={() => setTerminalHeight(220)}
          onDragEnd={() => {
            try {
              fitRef.current?.fit();
            } catch {
              // ignore
            }
          }}
          title={l("拖动调整终端高度 · 双击重置", "Drag to resize terminal · Double-click to reset")}
          className="-top-1 left-0 right-0"
        />
      )}

      {/* Header Strip (hidden inside FloatingPanelWindow? Keep slim toolbar for Clear/Restart/Status!) */}
      <div
        className={`${vp.isCompactHeight || isMinimized ? "h-7" : "h-8"} px-2.5 flex items-center justify-between gap-2 shrink-0`}
        style={{
          background: "var(--cut-surface)",
          borderBottom: isMinimized ? "none" : "1px solid var(--cut-border)",
        }}
      >
        <div
          className="flex items-center gap-2 min-w-0 flex-1"
          onDoubleClick={isDocked ? toggleTerminalMinimized : undefined}
        >
          {!floating && (
            <>
              <TerminalWindow size={13} style={{ color: "var(--cut-text-secondary)" }} />
              <span
                className="text-[11px] font-medium cut-mono shrink-0"
                style={{ color: "var(--cut-heading)" }}
              >
                {l("终端", "Terminal")}
              </span>
            </>
          )}
          <span
            className="w-1.5 h-1.5 rounded-full shrink-0"
            style={{ background: statusColor }}
          />
          {cwdLabel && (
            <span
              className="text-[10.5px] cut-mono truncate"
              style={{ color: "var(--cut-text-tertiary)" }}
              title={cwdLabel}
            >
              {cwdLabel}
            </span>
          )}
        </div>

        <div className="flex items-center gap-0.5 shrink-0">
          <button
            type="button"
            onClick={() => termRef.current?.clear()}
            className="cut-btn-ghost h-6 px-1.5 inline-flex items-center justify-center"
            title={l("清空终端输出", "Clear terminal buffer")}
            aria-label={l("清空终端", "Clear terminal")}
          >
            <Eraser size={12} />
          </button>
          <button
            type="button"
            onClick={() => setReconnectSeq((n) => n + 1)}
            className="cut-btn-ghost h-6 px-1.5 inline-flex items-center justify-center"
            title={l("重启终端会话", "Restart shell session")}
            aria-label={l("重启终端", "Restart terminal")}
          >
            <ArrowsClockwise size={12} />
          </button>

          {isDocked && (
            <>
              <button
                type="button"
                onClick={toggleTerminalMinimized}
                className="cut-btn-ghost h-6 px-1.5 inline-flex items-center justify-center"
                title={isMinimized ? l("展开终端", "Expand terminal") : l("折叠为状态栏", "Minimize terminal strip")}
                aria-label={isMinimized ? l("展开终端", "Expand terminal") : l("折叠终端", "Minimize terminal")}
              >
                {isMinimized ? <CaretUp size={12} /> : <CaretDown size={12} />}
              </button>
              <button
                type="button"
                onClick={handleToggleMaximize}
                className="cut-btn-ghost h-6 px-1.5 hidden sm:inline-flex items-center justify-center"
                title={l("切换终端高度（50% 视口）", "Toggle terminal height (50% viewport)")}
                aria-label={l("最大化终端", "Maximize terminal")}
              >
                <ArrowsOutSimple size={11} />
              </button>
              {onFloat && (
                <button
                  type="button"
                  onClick={onFloat}
                  className="cut-btn-ghost h-6 px-1.5 hidden lg:inline-flex items-center justify-center"
                  title={l("将终端分离为悬浮窗口", "Detach Terminal as floating window")}
                  aria-label={l("悬浮终端", "Float Terminal")}
                >
                  <AppWindow size={12} />
                </button>
              )}
              {onPopOut && (
                <button
                  type="button"
                  onClick={onPopOut}
                  className="cut-btn-ghost h-6 px-1.5 hidden lg:inline-flex items-center justify-center"
                  title={l("将终端弹出至独立窗口", "Pop out Terminal to separate window")}
                  aria-label={l("弹出终端", "Pop out Terminal")}
                >
                  <ArrowSquareOut size={12} />
                </button>
              )}
              <button
                type="button"
                onClick={() => setTerminalOpen(false)}
                className="cut-btn-ghost h-6 w-6 inline-flex items-center justify-center"
                title={l("关闭终端 (Ctrl+`)", "Close terminal (Ctrl+`)")}
                aria-label={l("关闭终端", "Close terminal")}
              >
                <X size={13} />
              </button>
            </>
          )}
        </div>
      </div>

      {/* Xterm Mount (kept alive while minimized so PTY WebSocket stays connected!) */}
      <div
        ref={hostRef}
        className={`cut-xterm-host overflow-hidden ${isMinimized ? "h-0 invisible pointer-events-none" : "flex-1 min-h-0"}`}
      />
    </div>
  );
}
