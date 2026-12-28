import { Readable } from "node:stream";
import { terminalFailure, terminalLines, terminalText } from "./terminalText.js";

interface FailedRequest {
  newResponse(body: ReadableStream | null, init: Response): Response;
  text(body: string, status: 500): Response;
}

/** For `app.onError`: Hono's own answer to a route that threw, with the error printed as a terminal may show it. */
export function answerFailedRoute(error: Error, request: FailedRequest): Response {
  if ("getResponse" in error && typeof error.getResponse === "function") {
    const answer: Response = error.getResponse();
    return request.newResponse(answer.body, answer);
  }
  console.error(terminalFailure(error));
  return request.text("Internal Server Error", 500);
}

function safeAssignErrorProp<K extends "message" | "stack" | "path">(
  error: NodeJS.ErrnoException,
  key: K,
  value: string,
): void {
  try {
    error[key] = value;
  } catch {
    // Bun / JavaScriptCore native SystemError instances can expose readonly
    // `message`, `stack`, or `path` properties even when Object.isFrozen() is false.
    try {
      Object.defineProperty(error, key, {
        value,
        configurable: true,
        writable: true,
      });
    } catch {
      // Non-configurable readonly property: leave intact rather than crashing the server.
    }
  }
}

/** `stream` as a response body. The HTTP server prints a failed read's error itself, so its text is escaped first. */
export function responseBody(stream: Readable): ReadableStream<Uint8Array> {
  stream.prependListener("error", (error: NodeJS.ErrnoException) => {
    if (!(error instanceof Error) || Object.isFrozen(error)) return;
    const stack = terminalLines(error.stack ?? "");
    safeAssignErrorProp(error, "message", terminalText(error.message));
    safeAssignErrorProp(error, "stack", stack);
    if (error.path) safeAssignErrorProp(error, "path", terminalText(error.path));
  });
  return Readable.toWeb(stream) as unknown as ReadableStream<Uint8Array>;
}
