import { localXY } from "../model";

/** Responses in the infrasound service's shapes for one volcano with one five-element array, relative to now. */
const BASE = "//infrasound.openkaldera.org/";
const VENT = { lon: 100.446, lat: -7.541 };
const POS = [
  ["XX.IS01..BDF", 100.415, -7.57],
  ["XX.IS02..BDF", 100.417, -7.5703],
  ["XX.IS03..BDF", 100.4158, -7.5683],
  ["XX.IS04..BDF", 100.4142, -7.5712],
  ["XX.IS05..BDF", 100.416, -7.5698],
] as const;

const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");

export function detection(now: number, i: number, kind: "explosion" | "degassing", over: Record<string, unknown> = {}) {
  const onset = now - (i * 47 + 12) * 60_000;
  return {
    name: `${BASE}detections/IS-A-${i}`,
    id: `IS-A-${i}`,
    volcano: "vol1",
    array_id: "IS-A",
    kind,
    onset: iso(onset),
    origin: iso(onset - 13_200),
    duration_s: kind === "explosion" ? 8 : 310,
    baz_deg: 46.8 + (i % 3) - 1,
    baz_dev_deg: (i % 3) - 1,
    velocity_m_s: 338,
    correlation: kind === "explosion" ? 0.93 : 0.71,
    peak_pa: kind === "explosion" ? 2.4 / (i + 1) : 0.08,
    reduced_pa: kind === "explosion" ? 10.8 / (i + 1) : 0.36,
    distance_km: 4.49,
    asr: kind === "explosion" ? 21000 : null,
    seismic_um_s: kind === "explosion" ? 114 : null,
    event_id: kind === "explosion" && i < 3 ? `ev-${i}` : null,
    catalogue: kind === "explosion" ? (i < 3 ? "created" : "failed") : "",
    simulated: true,
    ...over,
  };
}

function arrays(now: number) {
  const xy = localXY(POS.map(([, lon, lat]) => ({ lon, lat })));
  return {
    volcanoes: [{ id: "vol1", display_name: "Volcano One", vent: VENT }],
    arrays: [
      {
        name: `${BASE}arrays/IS-A`,
        id: "IS-A",
        volcano: "vol1",
        label: "South-west array",
        channel: "BDF",
        seismic: "XX.ST01..HHZ",
        centre: { lon: 100.4156, lat: -7.56992 },
        aperture_m: 352.4,
        elements: POS.map(([sid, lon, lat], i) => ({ sid, lon, lat, elevation_m: 1210 + i * 4, x_m: Math.round(xy[i]!.x * 100) / 100, y_m: Math.round(xy[i]!.y * 100) / 100 })),
        missing: [],
        vent: { azimuth_deg: 46.82, distance_km: 4.491 },
        processed_to: iso(now - 90_000),
        error: "",
        simulated: true,
        counts_24h: { explosion: 4, degassing: 2 },
        last_detection: detection(now, 0, "explosion"),
        processing: { band_hz: [0.5, 5], window_s: 20, step_s: 5, min_correlation: 0.6, velocity_m_s: [280, 420], baz_tolerance_deg: 10 },
      },
    ],
  };
}

function windows(from: number, to: number) {
  const t: number[] = [];
  const baz: number[] = [];
  const vel: number[] = [];
  const corr: number[] = [];
  const rms: number[] = [];
  const step = Math.max(5000, Math.round((to - from) / 1500 / 5000) * 5000);
  for (let s = Math.ceil(from / step) * step, k = 0; s < to; s += step, k++) {
    const coherent = k % 9 < 3;
    t.push(s);
    baz.push(coherent ? 46.8 + ((k * 37) % 7) - 3 : (k * 131) % 360);
    vel.push(coherent ? 335 + (k % 11) : 250 + ((k * 53) % 500));
    corr.push(coherent ? 0.75 + (k % 5) * 0.05 : ((k * 17) % 45) / 100);
    rms.push(coherent ? 0.05 : 0.012);
  }
  return { array_id: "IS-A", from: iso(from), to: iso(to), step_s: 5, window_s: 20, t, baz_deg: baz, velocity_m_s: vel, correlation: corr, rms_pa: rms };
}

export function settingsDoc() {
  return {
    vent: VENT,
    arrays: [
      {
        id: "IS-A",
        name: "South-west array",
        channel: "BDF",
        seismic: "XX.ST01..HHZ",
        elements: POS.map(([sid, lon, lat]) => ({ station: sid.split(".").slice(0, 2).join("."), lon, lat })),
      },
    ],
    processing: { band_hz: [0.5, 5], window_s: 20, step_s: 5, lag_s: 60 },
    detection: { explosion_min_reduced_pa: 1.0 },
    alarm: { window_min: 30, watch_reduced_pa: 5, warning_reduced_pa: 50 },
  };
}

export const settingsEntry = (now: number) => ({ scope: "vol1", version: 3, doc: settingsDoc(), updated_by: "user:admin@kaldera.local", updated_at: iso(now - 86_400_000), note: "" });

const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } });

/** GET responses of the infrasound service's array and settings routes; null for any other URL. */
export function infrasoundApi(url: string, now = Date.now()): Response | null {
  const u = new URL(url, "http://x");
  if (!u.pathname.startsWith("/api/infrasound/v1/")) return null;
  const rest = u.pathname.slice("/api/infrasound/v1".length);
  const q = (k: string, d: number) => (u.searchParams.get(k) ? Date.parse(u.searchParams.get(k)!) : d);
  if (rest === "/arrays") return json(arrays(now));
  const w = rest.match(/^\/arrays\/([^/]+)\/windows$/);
  if (w) return decodeURIComponent(w[1]!) === "IS-A" ? json(windows(q("from", now - 3_600_000), q("to", now))) : json({ error: "no such array" }, 404);
  if (rest === "/detections") {
    const from = q("from", now - 86_400_000);
    const to = q("to", now);
    const all = [0, 1, 2, 3].map((i) => detection(now, i * 4, "explosion")).concat([1, 5].map((i) => detection(now, i * 3, "degassing")));
    return json({ detections: all.filter((d) => Date.parse(d.onset) >= from && Date.parse(d.onset) < to).sort((a, b) => b.onset.localeCompare(a.onset)) });
  }
  if (rest === "/alarms") {
    const top = detection(now, 0, "explosion");
    return json({
      alarms: [
        {
          name: `${BASE}alarms/vol1.explosion`,
          id: "vol1.explosion",
          volcano_id: "vol1",
          kind: "explosion",
          level: "watch",
          value: top.reduced_pa,
          threshold: 5,
          count: 1,
          window_min: 30,
          array_id: "IS-A",
          since: top.onset,
          detail: `1 explosion in 30 min, largest ${top.reduced_pa.toPrecision(3)} Pa at 1 km on array IS-A (simulated)`,
        },
      ],
    });
  }
  if (rest === "/settings") return json({ scopes: [settingsEntry(now)] });
  if (rest === "/settings/vol1") return json(settingsEntry(now));
  if (rest === "/settings/vol1/history") return json({ versions: [settingsEntry(now)] });
  return null;
}
