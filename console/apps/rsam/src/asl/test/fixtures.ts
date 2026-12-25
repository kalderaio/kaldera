import recorded from "./recorded.json";

const REC = recorded as Record<string, unknown> & { recorded_at: string };
const ISO = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/;

/** Every timestamp moved so the recording ends now. */
function shift(v: unknown, by: number): unknown {
  if (typeof v === "string") return ISO.test(v) ? new Date(Date.parse(v) + by).toISOString().replace(".000Z", "Z") : v;
  if (Array.isArray(v)) return v.map((x) => shift(x, by));
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, shift(x, by)]));
  return v;
}

const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } });

/** Responses recorded from the asl service over a synthetic source on a known track (services/asl/tests/record_console.py), served by path. */
export function aslApi(url: string, now = Date.now()): Response | null {
  const path = url.split("?")[0]!;
  if (!path.startsWith("/api/asl/v1/")) return null;
  const rest = path.slice("/api/asl/v1".length);
  const body = REC[rest];
  if (body === undefined) return json({ error: `${rest} not found` }, 404);
  return json(shift(body, Math.floor((now - Date.parse(REC.recorded_at)) / 60_000) * 60_000));
}

/** The recorded calibration ids: a finished one waiting for review, and an accepted one. */
export const CALIBRATIONS = { pending: "cal-2", accepted: "cal-1" };
