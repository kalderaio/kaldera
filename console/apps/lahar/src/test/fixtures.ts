import recorded from "./recorded.json";

const REC = recorded as Record<string, unknown>;

/** Responses recorded from the lahar service with its sample data, served by path and target. */
export function laharApi(url: string): Response | null {
  const [path, query = ""] = url.split("?") as [string, string?];
  if (!path.startsWith("/api/lahar/v1/")) return null;
  const rest = path.slice("/api/lahar/v1".length);
  const q = new URLSearchParams(query);
  const target = ["river", "gauge", "detector"].find((k) => q.get(k) && /series|history/.test(rest));
  const key = target ? `${rest}?${target}=${q.get(target)}` : rest;
  const body = REC[key];
  if (body === undefined) return new Response(JSON.stringify({ error: `${rest} not found` }), { status: 404, headers: { "Content-Type": "application/json" } });
  return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
}
