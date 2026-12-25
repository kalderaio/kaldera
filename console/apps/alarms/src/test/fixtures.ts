import recorded from "./recorded.json";

const REC = recorded as Record<string, unknown>;

/** Responses recorded from the alarms service with its sample data, served by path; closed lists have their own. */
export function alarmsApi(url: string): Response | null {
  const [path, query = ""] = url.split("?") as [string, string?];
  if (!path.startsWith("/api/alarms/v1/")) return null;
  const rest = path.slice("/api/alarms/v1".length);
  const state = new URLSearchParams(query).get("state");
  const key = rest === "/alarms" && state === "closed" ? "/alarms?state=closed" : rest;
  const body = rest === "/alarms" && state === "shelved" ? { alarms: [] } : REC[key];
  if (body === undefined) return new Response(JSON.stringify({ error: `${rest} not found` }), { status: 404, headers: { "Content-Type": "application/json" } });
  return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
}
