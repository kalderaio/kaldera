/** An invented weekly report laid out by a template: made-up counts, lengths and pictures. */
import { exampleTemplate } from "../document/example";
import pictures from "./pictures.json";

export const TEMPLATED_DRAFT = "rpt-templated-draft";
export const TEMPLATED_SIGNED = "rpt-templated-signed";
export const LOGO = "a".repeat(64);
export const PHOTO = "b".repeat(64);

const DAY = 86_400_000;
const NAMES = { VTA: "Deep volcano-tectonic", VTB: "Shallow volcano-tectonic", MP: "Multiphase", RF: "Rockfall", TECT: "Tectonic" };
const RATE: Record<string, number> = { VTA: 2, VTB: 5, MP: 14, RF: 38, TECT: 1 };
const LINES = [{ id: "ln-1", title: "Post N – reflector 1", base: 3204.512, slope: -0.0004 }, { id: "ln-2", title: "Post S – reflector 2", base: 4811.207, slope: 0.0001 }];

const wobble = (i: number, k: number) => 0.5 + 0.5 * Math.sin(i * 1.7 + k * 2.3) * Math.cos(i * 0.31 + k);
const metres = (v: number) => v.toLocaleString("en-GB", { minimumFractionDigits: 3, maximumFractionDigits: 3 });
const iso = (t: number) => new Date(t).toISOString();

function template() {
  const x = exampleTemplate("en");
  const blocks = x.blocks.flatMap((b) =>
    b.id === "deformation-text"
      ? [b, { id: "lines", type: "table" as const, show: "lines", lines: LINES.map((l) => l.id), text: "Measured distances" }, { id: "lines-chart", type: "chart" as const, show: "lines", days: 90, lines: LINES.map((l) => l.id), text: "Distances over the last 90 days" }]
      : [b]);
  return { ...x, volcano: "volcano1", letterhead: { logo: LOGO, lines: ["Sample Volcano Observatory", "1 Example Street, Sample Town · observatory@example.org"] }, footer: "Sample Volcano Observatory", blocks };
}

function filled(now: number) {
  const end = Math.floor(now / DAY) * DAY - 7 * 3_600_000;
  const start = end - 7 * DAY;
  const days = Array.from({ length: 90 }, (_, i) => end - (90 - i) * DAY);
  const trend = Object.fromEntries(Object.keys(NAMES).map((c, k) => [c, days.map((_, i) => Math.round(RATE[c]! * 2 * wobble(i, k) * (i > 60 ? 1.3 : 1)))]));
  const week = Object.fromEntries(Object.entries(trend).map(([c, v]) => [c, v.slice(-7)]));
  const sum = (v: number[]) => v.reduce((a, b) => a + b, 0);
  const totals = Object.fromEntries(Object.entries(week).map(([c, v]) => [c, sum(v)]));
  const previous = Object.fromEntries(Object.entries(trend).map(([c, v]) => [c, sum(v.slice(-14, -7))]));
  const events = sum(Object.values(totals));
  const before = sum(Object.values(previous));
  const lines = LINES.map((l, k) => {
    const at = days.filter((_, i) => i % 2 === k % 2);
    return { id: l.id, title: l.title, kind: "edm", t: at.map(iso), m: at.map((_, i) => l.base + l.slope * i + 0.002 * wobble(i, k)) };
  });
  const long = (t: number) => new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "Asia/Jakarta" }).format(t);
  const values: Record<string, string> = {
    volcano: "Volcano 1", period: `${long(start)} – ${long(end - 1000)}`, period_start: long(start), period_end: long(end - 1000), report_date: long(now), level: "WATCH",
    "quakes.total": String(events), "quakes.previous": String(before), "quakes.compare": events > before ? "higher than" : "lower than",
    "plume.min": "50", "plume.max": "400", "plume.colour": "white and grey", "plume.density": "thin and moderate",
    "rockfall.list": "31 toward the south-west up to 1,800 m, and 12 toward the south up to 1,200 m", "pyroclastic_flow.list": "none",
    "rain.max": "43.6", "lahar.count": "1",
  };
  for (const [c, n] of Object.entries(totals)) values[`quakes.${c}`] = String(n);
  for (const l of lines) {
    const m = l.m.slice(-3);
    Object.assign(values, { [`line.${l.id}.min`]: metres(Math.min(...m)), [`line.${l.id}.max`]: metres(Math.max(...m)), [`line.${l.id}.change`]: String(Math.round((m.at(-1)! - m[0]!) * 1000) || 0).replace("-", "−") });
  }
  const ok = { status: "ok", error: "" };
  const data = {
    computed_at: iso(now), bin: "day", bins: days.slice(-7).map(iso),
    seismicity: { ...ok, types: Object.keys(NAMES), counts: week, total: Array.from({ length: 7 }, (_, i) => sum(Object.values(week).map((v) => v[i]!))), totals, events, energy_j: 0 },
    rsam: { ...ok, stations: [] },
    deformation: { ...ok, window_from: iso(start), window_to: iso(end), baselines: [], tilt: [] },
    lahar: { ...ok, rain: [["Gamma", 1], ["Omicron", 0.7], ["Kappa", 0.4]].map(([n, f]) => { const mm = [0, 2.1, 43.6, 18.2, 0, 6.4, 0].map((v) => Math.round(v * (f as number) * 10) / 10); return { river: String(n).toLowerCase(), display_name: n, mm, total_mm: Math.round(sum(mm) * 10) / 10 }; }), flow_events: [], lahars: [] },
    aviation: { ...ok, notices: [] },
    observations: {
      ...ok, entries: 58, posts: [], plume_height_m: [200, 400, 50, null, 150, 300, 250], events: [4, 9, 2, 3, 8, 10, 7], incandescence: [0, 1, 0, 0, 1, 2, 1], max_runout_m: 1800,
      by_direction: [{ direction: "SW", count: 31, max_runout_m: 1800 }, { direction: "S", count: 12, max_runout_m: 1200 }],
      by_place: [{ kind: "rockfall", place: "", direction: "SW", count: 31, max_runout_m: 1800 }, { kind: "rockfall", place: "", direction: "S", count: 12, max_runout_m: 1200 }],
      summit_seen: 41, shifts: 28, shifts_signed: 28, items: [],
    },
    level: { ...ok, at_start: "watch", at_end: "watch", changes: [], assessments: [] },
  };
  return { start, end, data, doc: { values, trend: { days: days.map(iso), counts: trend }, lines, type_names: NAMES, previous } };
}

const WRITTEN: Record<string, string> = {
  "deformation-text": "The two measured distances changed by less than a centimetre during the week, and tilt stayed within its usual daily range.",
  "conclusion-text": "Surface activity continued at the same level as the week before. Rockfalls still go mostly toward the south-west. Nothing measured this week suggests a change of activity level, which stays at **{level}**.",
};

export function templatedApi(path: string, now = Date.now()): unknown {
  const picture = { [`/report-pictures/${LOGO}`]: pictures.logo, [`/report-pictures/${PHOTO}`]: pictures.photo }[path];
  if (picture) return { id: path.split("/").at(-1), type: "image/png", data: picture };
  const x = template();
  if (path === "/report-templates/volcano1") return { ...x, version: 3, updated_at: iso(now - 9 * DAY), updated_by: "reviewer@example.org" };
  const signed = path === `/reports/${TEMPLATED_SIGNED}`;
  if (!signed && path !== `/reports/${TEMPLATED_DRAFT}` && path !== "/report-templates/volcano1/preview") return null;
  const f = filled(now);
  const blocks = x.blocks.map((b) => ({
    ...b,
    ...(signed || b.id === "deformation-text" ? { text: WRITTEN[b.id] ?? b.text } : {}),
    ...(signed && b.type === "picture" ? { picture: PHOTO } : {}),
    ...(signed && b.type === "text" && b.fill === "confirm" ? { confirmed: true } : {}),
  }));
  return {
    id: signed ? TEMPLATED_SIGNED : TEMPLATED_DRAFT, volcano: "volcano1", volcano_name: "Volcano 1", kind: "weekly", period_start: iso(f.start), period_end: iso(f.end), timezone: "Asia/Jakarta", version: 1,
    status: signed ? "signed" : "draft", narrative: "", recommendations: "", data: f.data, document: { ...x, template_version: 3, blocks, ...f.doc },
    created_by: "analyst@example.org", created_at: iso(now - 3_600_000), submitted_by: signed ? "analyst@example.org" : "", signed_by: signed ? "reviewer@example.org" : "", signed_at: signed ? iso(now - 600_000) : null,
    history: [{ at: iso(now - 3_600_000), by: "analyst@example.org", action: "created", comment: "" }],
  };
}
