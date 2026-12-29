#!/usr/bin/env bun
import {
  createHttpToolInvoker,
  createHttpToolLister,
  createMcpStudioServer,
  parseMcpScope,
} from "./server.js";

function main(): void {
  const scope = parseMcpScope(process.argv.slice(2), process.env);
  const invokeTool = createHttpToolInvoker(process.env, scope);
  const listTools = createHttpToolLister(process.env, scope);
  const server = createMcpStudioServer({
    scope,
    invokeTool,
    listTools,
    writeLine: (line) => {
      process.stdout.write(`${line}\n`);
    },
    logError: (msg) => {
      process.stderr.write(`${msg}\n`);
    },
  });

  process.stdin.setEncoding("utf8");
  let buffer = "";
  const inFlight = new Set<Promise<void>>();

  const dispatchLine = (line: string) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    const task = server
      .handleLine(trimmed)
      .catch((err) => {
        const message = err instanceof Error ? err.message : String(err);
        process.stderr.write(`[cut-studio-mcp] unhandled line error: ${message}\n`);
      })
      .finally(() => {
        inFlight.delete(task);
      });
    inFlight.add(task);
  };

  process.stdin.on("data", (chunk: string) => {
    buffer += chunk;
    let newlineIndex = buffer.indexOf("\n");
    while (newlineIndex !== -1) {
      const line = buffer.slice(0, newlineIndex);
      buffer = buffer.slice(newlineIndex + 1);
      dispatchLine(line);
      newlineIndex = buffer.indexOf("\n");
    }
  });

  process.stdin.on("end", async () => {
    if (buffer.trim()) {
      dispatchLine(buffer);
      buffer = "";
    }
    if (inFlight.size > 0) {
      await Promise.allSettled(Array.from(inFlight));
    }
    process.exit(0);
  });

  process.stdin.on("error", (err) => {
    process.stderr.write(`[cut-studio-mcp] stdin error: ${err.message}\n`);
  });

  const handleShutdownSignal = () => {
    server.cancelAll("MCP bridge terminated");
    process.exit(0);
  };
  process.on("SIGINT", handleShutdownSignal);
  process.on("SIGTERM", handleShutdownSignal);

  process.stdin.resume();
}

main();
