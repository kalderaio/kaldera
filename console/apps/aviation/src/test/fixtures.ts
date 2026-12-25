/**
 * The aviation service's answers, recorded from its sample data and moved in time so they end now, for the app's page
 * tests and the console's accessibility check.
 */
import recorded from "./recorded.json";

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;

function shift<T>(v: T, by: number): T {
  if (typeof v === "string") return (ISO.test(v) ? new Date(Date.parse(v) + by).toISOString() : v) as T;
  if (Array.isArray(v)) return v.map((x) => shift(x, by)) as T;
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, shift(x, by)])) as T;
  return v;
}

export function aviationData(now = Date.now()) {
  const { recorded_at, ...rest } = recorded;
  return structuredClone(shift(rest, now - Date.parse(recorded_at)));
}

const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } });

/** Answers a GET under /api/aviation/v1, or null for any other path. */
export function aviationApi(path: string, data = aviationData()): Response | null {
  const p = path.split("?")[0]!;
  if (!p.startsWith("/api/aviation/v1/")) return null;
  const r = p.slice("/api/aviation/v1".length);
  if (r === "/volcanoes") return json({ volcanoes: data.volcanoes });
  if (r === "/notices") {
    const q = new URLSearchParams(path.split("?")[1] ?? "");
    const status = q.get("status");
    return json({ notices: data.notices.filter((n) => !status || n.status === status) });
  }
  if (r === "/observations") return json({ observations: data.observations });
  if (r === "/settings") return json(data.settings);
  if (r === "/recipients") return json({ recipients: data.recipients });
  const del = /^\/notices\/([^/]+)\/deliveries$/.exec(r);
  if (del) return json({ deliveries: (data.deliveries as Record<string, unknown[]>)[decodeURIComponent(del[1]!)] ?? [] });
  const one = /^\/notices\/([^/]+)$/.exec(r);
  if (one) {
    const n = data.notices.find((x) => x.id === decodeURIComponent(one[1]!));
    return n ? json(n) : json({ error: "not found" }, 404);
  }
  const obs = /^\/observations\/([^/]+)$/.exec(r);
  if (obs) {
    const o = data.observations.find((x) => x.id === decodeURIComponent(obs[1]!));
    return o ? json(o) : json({ error: "not found" }, 404);
  }
  return json({ error: "not found" }, 404);
}
