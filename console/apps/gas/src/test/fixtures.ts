import recorded from "./recorded.json";

const REC = recorded as Record<string, unknown>;

/** Responses recorded from the gas service with its sample data, served by path (and instrument for scans). */
export function gasApi(url: string): Response | null {
  const [path, query = ""] = url.split("?") as [string, string?];
  if (!path.startsWith("/api/gas/v1/")) return null;
  const rest = path.slice("/api/gas/v1".length);
  const inst = new URLSearchParams(query).get("instrument");
  const key = rest === "/scans" && inst ? `${rest}?instrument=${inst}` : rest;
  const body = REC[key];
  if (body === undefined) return new Response(JSON.stringify({ error: `${rest} not found` }), { status: 404, headers: { "Content-Type": "application/json" } });
  return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
}

export const RECORDED_AT = Date.parse(REC.recorded_at as string);
