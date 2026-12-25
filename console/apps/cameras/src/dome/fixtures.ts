/** Responses in the infrasound service's camera shapes: one tracked camera with a growing dome, one still stream not tracked. */
export const TRACKED = "FDSN:XX_ST01_CM_Y_I_V";
export const UNTRACKED = "FDSN:XX_ST01_CT_Y_I_T";
const BASE = "//infrasound.openkaldera.org/";
const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
const HOUR = 3_600_000;

export function camera(now: number, over: Record<string, unknown> = {}) {
  return {
    name: `${BASE}cameras/${TRACKED}`,
    sid: TRACKED,
    volcano: "vol1",
    label: "Crater camera",
    kind: "visible",
    enabled: true,
    baseline: { x0: 0.3, y0: 0.72, x1: 0.7, y1: 0.72, search: 0.4 },
    sky: "bright",
    distance_m: 4500,
    hfov_deg: 30,
    rois: [
      { id: "gully-s", name: "South gully", kind: "rockfall", x: 0.55, y: 0.6, w: 0.2, h: 0.3 },
      { id: "summit", name: "Summit", kind: "incandescence", x: 0.42, y: 0.52, w: 0.16, h: 0.12 },
    ],
    levels: { change: 25, min_changed: 0.004, glow: 200, min_hot_px: 20 },
    profile_every_min: 10,
    link_window_s: 60,
    version: 4,
    updated_by: "user:admin@kaldera.local",
    updated_at: iso(now - 2 * 86_400_000),
    processed_to: iso(now - 120_000),
    error: "",
    latest_profile: { time: iso(now - 600_000), height_m: 151.2, volume_m3: 1_830_000, quality: 0.82 },
    ...over,
  };
}

function profiles(now: number, from: number, to: number, points: string) {
  const step = 2 * HOUR;
  const times: number[] = [];
  for (let t = Math.ceil(from / step) * step; t < Math.min(to, now); t += step) times.push(t);
  const k = points === "all" ? times.length : points === "none" ? 0 : Math.max(0, Math.min(Number(points) || 8, 200));
  const pick = new Set(points === "all" ? times.map((_, i) => i) : Array.from({ length: k }, (_, i) => Math.round((i * (times.length - 1)) / Math.max(1, k - 1))));
  const rows = times.map((t, i) => {
    const grow = (t - (now - 30 * 86_400_000)) / (30 * 86_400_000);
    const top = 120 + 32 * grow + ((i * 7) % 5) - 2;
    const half = 380 + 40 * grow;
    const x_m = Array.from({ length: 24 }, (_, j) => Math.round((-482 + (j * 964) / 23) * 100) / 100);
    const h_m = x_m.map((x) => Math.round(Math.max(0, top * (1 - (x / half) ** 2)) * 100) / 100);
    return { t, top, area: Math.round(top * half * 1.33), vol: Math.round(Math.PI * top * half * half * 0.5), q: 0.6 + ((i * 13) % 35) / 100, x_m, h_m };
  });
  const ref = rows[0]?.vol ?? 0;
  return {
    sid: TRACKED,
    from: iso(from),
    to: iso(to),
    reference: rows[0] ? iso(rows[0].t) : null,
    profiles: rows.map((r, i) => ({
      time: iso(r.t),
      height_m: Math.round(r.top * 100) / 100,
      area_m2: r.area,
      volume_m3: r.vol,
      volume_change_m3: Math.round(r.vol - ref),
      quality: Math.round(r.q * 1000) / 1000,
      ...(pick.has(i) ? { x_m: r.x_m, h_m: r.h_m } : {}),
    })),
  };
}

function counts(now: number, fromQ: number | null, toQ: number | null, seismicOk: boolean) {
  const end = Math.ceil((toQ ?? now) / HOUR) * HOUR;
  const start = Math.floor((fromQ ?? end - 48 * HOUR) / HOUR) * HOUR;
  const n = Math.max(0, Math.round((end - start) / HOUR));
  const t = Array.from({ length: n }, (_, i) => start + i * HOUR);
  const rock = t.map((ms) => (ms > now ? 0 : Math.floor(((ms / HOUR) * 7) % 5)));
  const linked = rock.map((r, i) => Math.min(r, (i * 3) % 3));
  return {
    sid: TRACKED,
    bin_s: 3600,
    t,
    rockfall: rock,
    incandescence: t.map((ms) => (ms > now ? 0 : Math.floor(((ms / HOUR) * 3) % 2))),
    linked,
    seismic: seismicOk ? rock.map((r, i) => (t[i]! > now ? 0 : r + ((i * 5) % 3) - 1 > 0 ? r + ((i * 5) % 3) - 1 : 0)) : null,
    seismic_type: "ROCKFALL",
  };
}

function detections(now: number, fromQ: number | null, toQ: number | null) {
  const from = fromQ ?? now - 24 * HOUR;
  const to = Math.min(toQ ?? now, now);
  const out = [];
  for (let i = 0; i < 6; i++) {
    const ms = to - (i + 1) * 3 * HOUR;
    if (ms < from) break;
    const rock = i % 3 !== 2;
    out.push({
      id: `cd-${i}`,
      sid: TRACKED,
      volcano: "vol1",
      time: iso(ms),
      roi_id: rock ? "gully-s" : "summit",
      kind: rock ? "rockfall" : "incandescence",
      value: rock ? 0.012 + i * 0.003 : 140 + i * 10,
      event_id: rock && i % 2 === 0 ? `ev-${i}` : null,
      event_type: rock && i % 2 === 0 ? "ROCKFALL" : null,
    });
  }
  return { detections: out.reverse() };
}

const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } });

/** GET responses of the infrasound service's camera routes; null for any other URL. */
export function domeApi(url: string, opts: { now?: number; tracked?: boolean; seismic?: boolean } = {}): Response | null {
  const now = opts.now ?? Date.now();
  const u = new URL(url, "http://x");
  if (!u.pathname.startsWith("/api/infrasound/v1/cameras")) return null;
  const rest = decodeURIComponent(u.pathname.slice("/api/infrasound/v1/cameras".length));
  const q = (k: string) => (u.searchParams.get(k) ? Date.parse(u.searchParams.get(k)!) : null);
  const tracked = opts.tracked ?? true;
  if (rest === "")
    return json({
      cameras: tracked ? [camera(now)] : [],
      streams: [
        { sid: TRACKED, station: "ST01", sensor: "Crater camera, visible", format: "jpeg", configured: tracked },
        { sid: UNTRACKED, station: "ST01", sensor: "Crater camera, thermal", format: "jpeg", configured: false },
      ],
    });
  if (!tracked || !rest.startsWith(`/${TRACKED}`)) return json({ error: "no such camera" }, 404);
  const sub = rest.slice(TRACKED.length + 1);
  if (sub === "/profiles") return json(profiles(now, q("from") ?? now - 7 * 86_400_000, q("to") ?? now, u.searchParams.get("points") ?? "8"));
  if (sub === "/counts") return json(counts(now, q("from"), q("to"), opts.seismic ?? true));
  if (sub === "/detections") return json(detections(now, q("from"), q("to")));
  return null;
}
