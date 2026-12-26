/**
 * A made-up volcano for tests and pictures: pressure rises twice; the summit tilts with it, earthquakes follow four
 * days later, gas and heat after them, and rain falls when it likes. No observatory's data.
 */
const DAY = 86_400;
const VOLCANO = "volcano1";
const noise = (seed: number) => {
  const x = Math.sin(seed * 12.9898 + 78.233) * 43758.5453;
  return x - Math.floor(x);
};
const wobble = (day: number, seed: number) => noise(Math.floor(day) * 7.13 + seed) - 0.5;
const today = () => Math.floor(Date.now() / 1000 / DAY);
const pulse = (d: number, at: number, wide: number) => Math.exp(-(((d - at) / wide) ** 2));
/** How fast pressure rises, by days before now. */
const rate = (day: number) => {
  const d = day - today();
  return 0.12 + pulse(d, -61, 9) + 1.5 * pulse(d, -17, 8) + 0.6 * pulse(d, -400, 14) + 0.25 * (noise(Math.floor(day / 3)) - 0.5);
};
const pressure = (day: number) => {
  let sum = 0;
  for (let d = today() - 480; d <= day; d++) sum += rate(d);
  return sum;
};
const rainOf = (day: number) => (noise(day * 3.7) > 0.72 ? noise(day * 1.9) * 48 : 0);
const iso = (day: number) => new Date(day * DAY * 1000).toISOString();
const days = (from: string | null, to: string | null) => {
  const a = Math.ceil(Date.parse(from ?? iso(today() - 90)) / 1000 / DAY);
  const b = Math.floor(Math.min(Date.now(), Date.parse(to ?? iso(today() + 1))) / 1000 / DAY);
  return Array.from({ length: Math.max(0, b - a + 1) }, (_, i) => a + i);
};
const round = (v: number) => Number(v.toPrecision(4));
const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } });

const TYPES: [string, string, string, number][] = [["VT", "Volcano-tectonic", "Vulkanik-tektonik", 5], ["MP", "Multiphase", "Fase banyak", 9], ["RF", "Rockfall", "Guguran", 14]];
const quakes = (day: number, k: number) => Math.max(0, Math.round(TYPES[k]![3] * Math.max(0.05, rate(day - 4)) * (1 + 0.7 * wobble(day, k))));

const line = (id: string, source: string, target: string, color: number, more: Record<string, unknown> = {}) => ({ id, source, target, slot: 0, style: "line", transform: "none", color, shift: 0, ...more });
const lane = (id: string, series: unknown[], more: Record<string, unknown> = {}) => ({ id, height: "medium", scale: "value", series, ...more });
const spec = (more: Record<string, unknown> = {}) => ({
  range: { kind: "last", days: 90 }, step: "auto", marks: ["levels", "eruptions", "observations"],
  lanes: [
    lane("l1", [line("s1", "tilt", "ST01:radial", 1)]),
    lane("l2", [line("s2", "quakes", "", 2, { style: "bars" })]),
    lane("l3", [line("s3", "so2", "", 3, { style: "dots" })], { height: "small" }),
    lane("l4", [line("s4", "rain", "river1", 5, { style: "bars" })], { height: "small" }),
  ],
  pair: { a: "s1", b: "s2", lag: 0 }, compare: null,
  notes: [{ id: "n1", from: iso(today() - 24), to: iso(today() - 10), text: "Tilt rises first, the earthquakes follow a few days later.", by: "analyst@example.org" }],
  ...more,
});
const board = (id: string, kind: string, title: string, more: Record<string, unknown> = {}) => ({
  id, kind, title, description: "", volcano: kind === "board" ? VOLCANO : "", shared: true, spec: spec(), version: 1, can_edit: true, name: `//obslog.openkaldera.org/boards/${id}`,
  created_at: iso(today() - 20), created_by: "analyst@example.org", updated_at: iso(today() - 2), updated_by: "analyst@example.org", ...more,
});
export const BOARDS = () => [
  board("brd-1", "board", "Tilt before the earthquakes", { description: "The two rises since the start of the season, with rain to rule it out." }),
  board("brd-2", "board", "Dome growth, first pulse", { shared: false, spec: spec({ range: { kind: "fixed", from: iso(today() - 80), to: iso(today() - 40) }, notes: [] }) }),
  board("brd-3", "board", "Weekly meeting", { can_edit: false, updated_by: "reviewer@example.org", spec: spec({ range: { kind: "last", days: 30 }, notes: [] }) }),
  board("tpl-1", "template", "Weekly comparison", { description: "The lanes the Monday meeting looks at.", spec: spec({ range: { kind: "last", days: 30 }, notes: [], pair: null }) }),
];

/** Boards only: what a11yPages adds to its own answers. */
export function boardsApi(url: string, init?: RequestInit): Response | null {
  const { pathname } = new URL(url, "http://x");
  if (!pathname.startsWith("/api/obslog/v1/boards")) return null;
  const id = pathname.split("/")[5];
  if (init?.method === "POST" || init?.method === "PUT") {
    const input = JSON.parse(String(init.body)) as Record<string, unknown>;
    return json({ ...board(id ?? "brd-new", "board", ""), ...input, version: Number(input.version ?? 0) + 1 }, id ? 200 : 201);
  }
  if (init?.method === "DELETE") return new Response(null, { status: 204 });
  if (!id) return json({ boards: BOARDS() });
  const one = BOARDS().find((b) => b.id === id);
  return one ? json(one) : json({ error: "no such board" }, 404);
}

/** The volcano's measurements, from the services' own routes. */
export function measurementsApi(url: string): Response | null {
  const { pathname: p, searchParams: q } = new URL(url, "http://x");
  const span = days(q.get("from") ?? q.get("start"), q.get("to") ?? q.get("end"));
  const t = span.map((d) => iso(d + 0.5)).filter((x) => Date.parse(x) <= Date.now());
  const at = (f: (day: number) => number) => t.map((_, i) => round(f(span[i]!)));
  switch (p) {
    case "/api/events/v1/volcanoes":
      return json({ volcanoes: [{ id: VOLCANO, timezone: "Asia/Jakarta" }] });
    case "/api/events/v1/event-types":
      return json({ types: TYPES.map(([code, name_en, name_id], sort) => ({ code, name_en, name_id, active: true, sort })) });
    case "/api/events/v1/seismicity": {
      const hour = q.get("bin") === "hour";
      const bins = span.flatMap((d) => (hour ? Array.from({ length: 24 }, (_, h) => d + h / 24) : [d])).filter((d) => d * DAY * 1000 <= Date.now());
      const count = (d: number, k: number) => (hour ? Math.round((quakes(Math.floor(d), k) / 24) * 2 * noise(d * 91 + k)) : quakes(d, k));
      const counts = Object.fromEntries(TYPES.map(([code], k) => [code, bins.map((d) => count(d, k))]));
      const energy = Object.fromEntries(Object.entries(counts).map(([code, v]) => [code, v.map((n, i) => n * 2e5 * (1 + 8 * noise(i + 5)))]));
      const total = (m: Record<string, number[]>) => bins.map((_, i) => Object.values(m).reduce((a, v) => a + v[i]!, 0));
      return json({ bins: bins.map(iso), counts, energy_j: energy, total: { counts: total(counts), energy_j: total(energy) } });
    }
    case "/api/events/v1/activity-levels":
      return json({ history: [["normal", -500], ["waspada", -58], ["siaga", -13]].map(([level, d], id) => ({ id, level, at: iso(today() + Number(d)) })) });
    case "/api/events/v1/eruptions":
      return json({ eruptions: [{ id: "er-1", status: "declared", began_at: iso(today() - 8), ended_at: iso(today() - 4.5), note: "Small explosions from the summit" }] });
    case "/api/obslog/v1/entries":
      return json({ entries: span.filter((d) => noise(d * 5.3) < 0.18 * rate(d - 4)).map((d) => ({ id: `obs-${d}`, observed_at: iso(d + 0.3), notes: "", activity: [{ kind: noise(d) > 0.8 ? "pyroclastic_flow" : "rockfall", runout_m: Math.round(400 + 900 * noise(d * 2)), count: 1 }] })) });
    case "/api/planner/v1/maintenance":
      return json({ schedules: [{ id: "m1", station: "ST01", title: "Battery check", log: [{ id: "g1", day: iso(today() - 41).slice(0, 10) }] }] });
    case "/api/fdsnws/v1/streams":
      return json({ streams: ["ST01", "ST02", "ST03"].map((station) => ({ sid: `FDSN:XX_${station}_RS_U_X_Z`, network: "XX", station, location: "RS", channel: "UXZ", kind: "scalar", sample_rate: 1 / 60, sensor: "" })) });
    case "/api/fdsnws/v1/series": {
      const scale = 300 + 80 * (q.get("sid")!.charCodeAt(12) % 5);
      const points = span.flatMap((d) => Array.from({ length: 12 }, (_, i) => d + i / 12)).filter((d) => d * DAY * 1000 <= Date.now()).map((d) => {
        const v = scale * (0.8 + 1.6 * rate(Math.floor(d) - 3) + rainOf(Math.floor(d)) / 60 + 0.4 * noise(d * 31));
        return { t: iso(d), min: v * 0.9, max: v * 1.1 };
      });
      return json({ sid: q.get("sid"), kind: "scalar", sample_rate: 1, start: iso(span[0]!), end: iso(span[span.length - 1]!), decimated: true, points });
    }
    case "/api/deformation/v1/tilt/stations":
      return json({ stations: [{ station: "ST01" }, { station: "ST03" }] });
    case "/api/deformation/v1/tilt/series": {
      const k = q.get("station") === "ST01" ? 1 : 0.6;
      return json({ t, radial: at((d) => k * (11 * rate(d) + 1.2 * wobble(d, 3))), tangential: at((d) => k * (2 * rate(d) + 1.5 * wobble(d, 4))) });
    }
    case "/api/deformation/v1/baselines":
      return json({ baselines: [{ id: "b1", a: "ST01", b: "ST03" }] });
    case "/api/deformation/v1/baselines/b1/series":
      return json({ t, dl: at((d) => 0.7 * pressure(d) + 1.5 * wobble(d, 8)) });
    case "/api/deformation/v1/stations":
      return json({ stations: [{ code: "ST01", role: "monitor" }, { code: "ST02", role: "monitor" }] });
    case "/api/deformation/v1/solutions":
      return json({ t, e: at((d) => 0.3 * pressure(d) + 3 * wobble(d, 5)), n: at((d) => -0.2 * pressure(d) + 3 * wobble(d, 6)), u: at((d) => 0.8 * pressure(d) + 6 * wobble(d, 7)) });
    case "/api/deformation/v1/edm/lines":
      return json({ lines: [] });
    case "/api/gas/v1/instruments":
      return json({ instruments: [{ kind: "doas" }, { kind: "multigas" }] });
    case "/api/gas/v1/flux/daily": {
      const end = Date.parse(q.get("to") ?? iso(today())) / 1000 / DAY;
      const list = Array.from({ length: Number(q.get("days") ?? 30) }, (_, i) => Math.floor(end) - i).reverse().filter((d) => d < today() && noise(d * 2.3) > 0.25);
      return json({ days: list.map((d) => ({ day: iso(d).slice(0, 10), mean_t_d: Math.round(180 + 260 * rate(d - 6) + 120 * wobble(d, 9)) })) });
    }
    case "/api/gas/v1/multigas":
      return json({ readings: span.flatMap((d) => [0.2, 0.6].map((h) => ({ at: iso(d + h), quality: "good", co2_so2: round(1.5 + 2.2 * rate(d + 3) + wobble(d + h * 9, 10)), h2s_so2: 0.4, h2o_so2: 32 }))) });
    case "/api/thermal/v1/cameras":
      return json({ cameras: [{ sid: "CAM1", label: "Summit camera", station: "ST02", rois: [{ id: "dome", label: "Dome" }] }] });
    case "/api/thermal/v1/cameras/CAM1/series":
      return json({ series: [{ roi: "dome", samples: t.map((x, i) => ({ at: x, max_c: round(210 + 120 * rate(span[i]! - 5) + 40 * wobble(span[i]!, 11)) })) }] });
    case "/api/thermal/v1/hotspots/vrp":
      return json({ overpasses: t.map((x, i) => ({ at: x, vrp_mw: noise(span[i]! * 6.1) > 0.45 ? round(2 + 14 * rate(span[i]! - 5) * noise(span[i]!)) : null })) });
    case "/api/lahar/v1/rivers":
      return json({ rivers: [{ id: "river1", display_name: "North river" }] });
    case "/api/lahar/v1/rain/series": {
      const from = Date.parse(q.get("from")!) / 1000;
      const n = Math.round((Math.min(Date.now() / 1000, Date.parse(q.get("to")!) / 1000) - from) / 3600);
      return json({ from: q.get("from"), step_s: 3600, values: Array.from({ length: Math.max(0, n) }, (_, i) => { const s = from + i * 3600; return Math.floor(s / 3600) % 24 < 4 ? round(rainOf(Math.floor(s / DAY)) / 4) : 0; }) });
    }
    case "/api/infrasound/v1/arrays":
      return json({ arrays: [{ volcano: VOLCANO }] });
    case "/api/infrasound/v1/detections":
      return json({ detections: span.flatMap((d) => (d > today() - 9 && d < today() - 4 ? Array.from({ length: 1 + Math.floor(6 * noise(d)) }, (_, i) => ({ onset: iso(d + i / 9) })) : [])) });
    case "/api/forecast/v1/dvv/pairs":
      return json({ pairs: [{ pair: "ST01-ST02", days: 200 }] });
    case "/api/forecast/v1/dvv/series":
      return json({ t, dvv: at((d) => -0.05 * rate(d) + 0.02 * wobble(d, 12)), pairs: [{ pair: "ST01-ST02", t, dvv: at((d) => -0.05 * rate(d)) }] });
    default:
      return null;
  }
}
