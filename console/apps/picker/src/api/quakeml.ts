/** QuakeML export downloads. */
import { ApiError, getToken } from "@openkaldera/sdk";
import { BASE } from "./base";
import { EventQuery, eventsUrl } from "./events";

export function quakemlUrl(q: EventQuery): string {
  return eventsUrl(q).replace(`${BASE}/events?`, `${BASE}/events/quakeml?`);
}

export function eventQuakemlUrl(id: string): string {
  return `${BASE}/events/${encodeURIComponent(id)}/quakeml`;
}

/** Downloads a QuakeML document with the session's token (a plain link cannot send it). */
export async function downloadQuakeml(url: string, filename: string): Promise<void> {
  const token = getToken();
  const res = await fetch(url, { headers: { Accept: "application/xml", ...(token ? { Authorization: `Bearer ${token}` } : {}) } });
  if (!res.ok) throw new ApiError(res.status, (await res.text().catch(() => "")).trim() || res.statusText);
  const blob = await res.blob();
  const href = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = href;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(href), 10_000);
}
