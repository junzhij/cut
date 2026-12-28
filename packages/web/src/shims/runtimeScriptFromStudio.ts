export async function getHyperframeRuntimeScript(): Promise<string> {
  const response = await fetch("/api/runtime.js", { credentials: "same-origin" });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.text();
}
