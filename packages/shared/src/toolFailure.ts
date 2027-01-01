const KIND_BY_STATUS: Record<number, string> = {
  400: "invalid",
  403: "blocked",
  404: "not-found",
  409: "blocked",
  503: "unavailable",
};

function kindOf(code: string, status: unknown): string {
  if (/NOT_FOUND$/.test(code)) return "not-found";
  if (/^INVALID_|_REQUIRED$|^UNKNOWN_TOOL$/.test(code)) return "invalid";
  if (/READ_ONLY$|DENIED$|BLOCKED$/.test(code)) return "blocked";
  if (/UNAVAILABLE$/.test(code)) return "unavailable";
  return (typeof status === "number" && KIND_BY_STATUS[status]) || "failed";
}

/**
 * Gives every failed tool result the same two fields, whichever server or Studio tab it came from:
 * `kind` to branch on and `error` to read. Other fields are kept.
 */
export function normalizeToolFailure(result: unknown): unknown {
  if (typeof result !== "object" || result === null || Array.isArray(result)) return result;
  const failure = result as Record<string, unknown>;
  if (failure.ok !== false) return result;
  const { reason, ...rest } = failure;
  const error = failure.error ?? reason ?? "The tool failed without saying why";
  const kind =
    typeof failure.kind === "string"
      ? failure.kind
      : kindOf(typeof failure.code === "string" ? failure.code : "", failure.status);
  return { ...rest, kind, error };
}
