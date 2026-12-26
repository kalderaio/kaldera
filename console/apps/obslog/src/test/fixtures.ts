/**
 * The obslog service's answers, recorded from its sample data and moved in time so they end now, for the app's page
 * tests and the console's accessibility check.
 */
import recorded from "./recorded.json";
import { templatedApi } from "./templated";

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;

function shift<T>(v: T, by: number): T {
  if (typeof v === "string") return (ISO.test(v) ? new Date(Date.parse(v) + by).toISOString() : v) as T;
  if (Array.isArray(v)) return v.map((x) => shift(x, by)) as T;
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, shift(x, by)])) as T;
  return v;
}

export function obslogData(now = Date.now()) {
  const { recorded_at, ...rest } = recorded;
  return structuredClone(shift(rest, now - Date.parse(recorded_at)));
}

export const SIGNED_REPORT = recorded.reports.find((r) => r.status === "signed")!.id;
export const DRAFT_REPORT = recorded.reports.find((r) => r.status === "draft")!.id;
export const SIGNED_SHIFT = Object.keys(recorded.shift_details)[0]!;
export const AN_ENTRY = recorded.entries[0]!.id;

const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } });

/** Answers a GET under /api/obslog/v1, or null for any other path. */
export function obslogApi(path: string, data = obslogData()): Response | null {
  const [p, search = ""] = path.split("?") as [string, string?];
  if (!p.startsWith("/api/obslog/v1/")) return null;
  const q = new URLSearchParams(search);
  const r = p.slice("/api/obslog/v1".length);
  const templated = templatedApi(r);
  if (templated) return json(templated);
  if (r === "/volcanoes") return json({ volcanoes: data.volcanoes });
  if (r === "/posts") return json({ posts: data.posts });
  if (r === "/settings") return json(data.settings);
  if (r === "/entries") {
    const shiftId = q.get("shift");
    return json({ entries: data.entries.filter((e) => !shiftId || e.shift_id === shiftId) });
  }
  if (r === "/shifts") return json({ shifts: data.shifts });
  if (r === "/reports") {
    const kind = q.get("kind");
    const status = q.get("status");
    const list = data.reports.filter((x) => (!kind || x.kind === kind) && (!status || x.status === status)).map(({ data: _d, ...x }) => x);
    return json({ reports: list, total: list.length });
  }
  const shiftOne = /^\/shifts\/([^/]+)$/.exec(r);
  if (shiftOne) {
    const s = (data.shift_details as Record<string, unknown>)[decodeURIComponent(shiftOne[1]!)];
    return s ? json(s) : json({ error: "not found" }, 404);
  }
  const entryOne = /^\/entries\/([^/]+)$/.exec(r);
  if (entryOne) {
    const e = data.entries.find((x) => x.id === decodeURIComponent(entryOne[1]!));
    return e ? json(e) : json({ error: "not found" }, 404);
  }
  const del = /^\/reports\/([^/]+)\/deliveries$/.exec(r);
  if (del) return json({ publication: null, recipients: [] });
  const one = /^\/reports\/([^/]+)$/.exec(r);
  if (one) {
    const x = data.reports.find((y) => y.id === decodeURIComponent(one[1]!));
    return x ? json(x) : json({ error: "not found" }, 404);
  }
  return json({ error: "not found" }, 404);
}
