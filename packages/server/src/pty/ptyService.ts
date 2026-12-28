import type { TerminalClientWsMessage, TerminalServerWsMessage } from "@cut/shared";
import { existsSync } from "node:fs";

export interface PtyWsSink {
  send(data: string): void;
  close?(code?: number, reason?: string): void;
}

export interface PtySessionHandle {
  readonly id: string;
  readonly cwd: string;
  readonly shell: string;
  write(data: string): void;
  resize(cols: number, rows: number): void;
  handleClientMessage(raw: string | Buffer | Uint8Array): void;
  close(): Promise<void>;
}

export interface OpenPtyOptions {
  id: string;
  cwd: string;
  sink: PtyWsSink;
  cols?: number;
  rows?: number;
  shell?: string;
  env?: Record<string, string | undefined>;
}

function resolveDefaultShell(overrideShell?: string): string {
  if (overrideShell && existsSync(overrideShell)) return overrideShell;
  const envShell = process.env.SHELL;
  if (envShell && existsSync(envShell)) return envShell;
  if (existsSync("/bin/bash")) return "/bin/bash";
  return "/bin/sh";
}

function clampDim(value: number | undefined, fallback: number, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(value)));
}

export class PtyService {
  private readonly sessions = new Map<string, PtySessionHandle>();

  openSession(opts: OpenPtyOptions): PtySessionHandle {
    const shell = resolveDefaultShell(opts.shell);
    const cols = clampDim(opts.cols, 100, 10, 400);
    const rows = clampDim(opts.rows, 28, 4, 200);
    const decoder = new TextDecoder();
    let closed = false;
    let exited = false;

    const sendMsg = (msg: TerminalServerWsMessage) => {
      if (closed) return;
      try {
        opts.sink.send(JSON.stringify(msg));
      } catch {
        // socket closed
      }
    };

    const shellArgs = shell.endsWith("bash") || shell.endsWith("zsh") ? ["-l"] : [];
    const proc = Bun.spawn([shell, ...shellArgs], {
      cwd: opts.cwd,
      env: {
        ...process.env,
        ...opts.env,
        TERM: "xterm-256color",
        COLORTERM: "truecolor",
      },
      terminal: {
        cols,
        rows,
        data(_term, data) {
          const text = typeof data === "string" ? data : decoder.decode(data, { stream: true });
          if (text) sendMsg({ type: "output", data: text });
        },
      },
    });

    sendMsg({ type: "ready", cwd: opts.cwd, shell });

    void proc.exited
      .then((code) => {
        exited = true;
        sendMsg({ type: "exit", code });
        this.sessions.delete(opts.id);
      })
      .catch(() => {
        exited = true;
        this.sessions.delete(opts.id);
      });

    const handle: PtySessionHandle = {
      id: opts.id,
      cwd: opts.cwd,
      shell,
      write(data: string) {
        if (closed || exited) return;
        try {
          proc.terminal?.write(data);
        } catch {
          // ignore write after close
        }
      },
      resize(newCols: number, newRows: number) {
        if (closed || exited) return;
        try {
          proc.terminal?.resize(
            clampDim(newCols, cols, 10, 400),
            clampDim(newRows, rows, 4, 200),
          );
        } catch {
          // ignore resize error
        }
      },
      handleClientMessage(raw: string | Buffer | Uint8Array) {
        let parsed: TerminalClientWsMessage;
        try {
          const text = typeof raw === "string" ? raw : new TextDecoder().decode(raw);
          parsed = JSON.parse(text) as TerminalClientWsMessage;
        } catch {
          sendMsg({ type: "error", message: "Invalid JSON message" });
          return;
        }
        if (parsed.type === "input" && typeof parsed.data === "string") {
          handle.write(parsed.data);
        } else if (parsed.type === "resize") {
          handle.resize(parsed.cols, parsed.rows);
        } else if (parsed.type === "ping") {
          sendMsg({ type: "pong", ts: parsed.ts });
        }
      },
      async close() {
        if (closed) return;
        closed = true;
        try {
          proc.terminal?.close();
        } catch {
          // ignore
        }
        if (!exited) {
          await Promise.race([
            proc.exited.catch(() => 0),
            new Promise<void>((r) => setTimeout(r, 150)),
          ]);
        }
        if (!exited) {
          try {
            proc.kill("SIGTERM");
          } catch {
            // ignore
          }
          await Promise.race([
            proc.exited.catch(() => 0),
            new Promise<void>((r) => setTimeout(r, 400)),
          ]);
        }
        if (!exited) {
          try {
            proc.kill("SIGKILL");
          } catch {
            // ignore
          }
        }
      },
    };

    const sessionClose = handle.close.bind(handle);
    handle.close = async () => {
      this.sessions.delete(opts.id);
      await sessionClose();
    };

    this.sessions.set(opts.id, handle);
    return handle;
  }

  get activeCount(): number {
    return this.sessions.size;
  }

  async closeAll(): Promise<void> {
    const all = [...this.sessions.values()];
    this.sessions.clear();
    await Promise.allSettled(all.map((s) => s.close()));
  }
}
