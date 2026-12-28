import { api } from "./api";

export async function buildAuthenticatedWsUrl(
  path: string,
  queryParams?: Record<string, string | number | undefined>,
): Promise<string> {
  const { ticket } = await api.getWsTicket();
  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  const url = new URL(`${proto}//${window.location.host}${path}`);
  url.searchParams.set("ticket", ticket);
  if (queryParams) {
    for (const [key, val] of Object.entries(queryParams)) {
      if (val !== undefined && val !== "") {
        url.searchParams.set(key, String(val));
      }
    }
  }
  return url.toString();
}
