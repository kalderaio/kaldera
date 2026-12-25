/** Responses in the shape the forecast service, the alarm system's criteria routes, events and deformation serve, built
 * from synthetic series around now: an event rate accelerating towards a failure 30 hours after the data end, dv/v
 * dropping over the last two weeks, and two rules on the test volcano. */

const H = 3_600_000;
const DAY = 24 * H;
const NOW = Math.floor(Date.now() / H) * H;
const iso = (ms: number) => new Date(ms).toISOString().replace(".000Z", "Z");
const day = (ms: number) => iso(ms).slice(0, 10);
const json = (v: unknown, status = 200) => new Response(status === 204 ? null : JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } });
const wobble = (i: number) => Math.sin(i * 1.7) * 0.5 + Math.sin(i * 0.37) * 0.5;

export const VOLCANO = "volcano1";
export const PAIRS = ["XX.ST01-XX.ST03", "XX.ST01"];
const NOISE = { enabled: true, pairs: PAIRS, channel: "HHZ", band_hz: [0.5, 2], max_lag_s: 30, coda_s: [5, 25], stack_days: 5, reference_days: 0, max_stretch: 0.02, lookback_days: 60, signature: "a1b2c3d4e5f6", sample_rate_hz: 10 };

const dvvDays = Array.from({ length: 60 }, (_, i) => NOW - (60 - i) * DAY);
const pairSeries = (k: number) => {
  const dvv = dvvDays.map((_, i) => Number((0.02 * wobble(i + k) - (i > 45 ? (i - 45) * 0.012 : 0)).toFixed(5)));
  const cc = dvvDays.map((_, i) => Number((0.82 - 0.1 * Math.abs(wobble(i * 2 + k)) - (i > 45 ? 0.01 * (i - 45) : 0)).toFixed(4)));
  const err = dvvDays.map((_, i) => Number((0.01 + 0.004 * Math.abs(wobble(i + 3 * k))).toFixed(5)));
  return { pair: PAIRS[k]!, t: dvvDays.map((d) => `${day(d)}T12:00:00Z`), dvv, cc, err };
};
const P = [pairSeries(0), pairSeries(1)];
const pairOut = (k: number) => ({ pair: PAIRS[k], kind: PAIRS[k]!.includes("-") ? "cross" : "auto", days: 58 - k * 3, first_day: day(dvvDays[0]!), last_day: day(dvvDays.at(-1)!), latest: { day: day(dvvDays.at(-1)!), dvv: P[k]!.dvv.at(-1), cc: P[k]!.cc.at(-1), err: P[k]!.err.at(-1) } });

const volcanoes = {
  volcanoes: [
    { id: VOLCANO, display_name: "Volcano 1", noise: NOISE, pairs: [pairOut(0), pairOut(1)], fits: 1, last_pass: { days: 2, empty: 0, seconds: 41.3 } },
    { id: "othervolcano", display_name: "Other Volcano", noise: { ...NOISE, enabled: false, pairs: [] }, pairs: [], fits: 0, last_pass: null },
  ],
};

const inputs = {
  kinds: [
    { kind: "event_rate", unit: "events/h", counts: true, station: "none" },
    { kind: "rsam", unit: "counts", counts: false, station: "required" },
    { kind: "dr", unit: "cm²", counts: false, station: "required" },
    { kind: "tilt_rate", unit: "µrad/day", counts: false, station: "optional" },
  ],
  methods: ["linear", "mle"],
};

/** A failure forecast over the last eight days in 4-hour bins, failure 30 hours after the data end. */
function ffmResult() {
  const start = NOW - 8 * DAY;
  const tf = NOW + 30 * H;
  const bins = Array.from({ length: 48 }, (_, i) => start + i * 4 * H);
  const rate = bins.map((b, i) => Number((400 / Math.max((tf - b) / H, 1) * (1 + 0.15 * wobble(i))).toFixed(4)));
  const curve = (k: number) => {
    const t = Array.from({ length: 30 }, (_, i) => start + ((tf - start) * i) / 30);
    return { t: t.map(iso), inverse: t.map((x) => Number((((tf - x) / H) / 400 * k).toFixed(5))) };
  };
  const hind = (shift: number) =>
    Array.from({ length: 8 }, (_, i) => {
      const cut = start + 4 * DAY + i * 12 * H;
      const off = (8 - i) * shift * H;
      return { cut: iso(cut), tf: iso(tf + off), lo: iso(tf + off - 10 * H), hi: i < 2 ? null : iso(tf + off + 16 * H) };
    });
  return {
    label: "Decision support: a forecast from one precursor's trend, not a prediction to act on alone",
    reference_time: iso(start),
    fit_from: iso(start),
    unit: "events/h",
    counts: true,
    bins: { t: bins.map(iso), rate, inverse: rate.map((r) => Number((1 / r).toFixed(6))) },
    fits: {
      linear: { method: "linear", ok: true, reason: "", tf: iso(tf - 2 * H), lo: iso(tf - 9 * H), hi: iso(tf + 6 * H), tf_h: 220, lo_h: 213, hi_h: 228, p: 1, k: null, slope: -0.0025, intercept: 0.55, r2: 0.96, loglik: null, n: 48 },
      mle: { method: "mle", ok: true, reason: "", tf: iso(tf + H), lo: iso(tf - 6 * H), hi: null, tf_h: 223, lo_h: 216, hi_h: null, p: 1.04, k: 410, slope: null, intercept: null, r2: null, loglik: -152.3, n: 48 },
    },
    curves: { linear: curve(1), mle: curve(1.04) },
    skill: {
      linear: { reference: "final", coverage: 0.75, median_error_h: 6.2, spread_h: 4.1, first_hit_lead_h: 52, hindcasts: hind(2) },
      mle: { reference: "final", coverage: 0.875, median_error_h: 4.4, spread_h: 3.2, first_hit_lead_h: 64, hindcasts: hind(1.5) },
    },
    observed_tf: null,
    warnings: ["fewer than 30 events in the fit window"],
    computed_at: iso(NOW),
  };
}

export const FIT_ID = "ff-0000000001";
const params = { start: iso(NOW - 8 * DAY), end: iso(NOW), bin_h: 4, methods: ["linear", "mle"], p: null, fit_start: null, observed_tf: null };
const storedFit = { name: `//forecast.openkaldera.org/fits/${FIT_ID}`, id: FIT_ID, volcano: VOLCANO, label: "VT swarm acceleration", input: { kind: "event_rate", types: ["VTA", "VTB"] }, params, result: ffmResult(), note: "Checked against RSAM.", created_by: "reviewer@example.org", created_at: iso(NOW - 2 * H) };
const fitSummary = (() => {
  const r = storedFit.result;
  return { ...storedFit, result: { label: r.label, fits: r.fits, warnings: r.warnings, unit: r.unit, observed_tf: null, skill: Object.fromEntries(Object.entries(r.skill).map(([m, s]) => [m, { ...s, hindcasts: undefined }])) } };
})();

function dvvSeries() {
  const comb = dvvDays.map((_, i) => {
    const w = P.map((p) => 1 / p.err[i]! ** 2);
    const sw = w.reduce((a, b) => a + b, 0);
    return { dvv: P.reduce((a, p, k) => a + p.dvv[i]! * w[k]!, 0) / sw, cc: P.reduce((a, p) => a + p.cc[i]!, 0) / P.length, err: Math.sqrt(1 / sw) };
  });
  return { volcano: VOLCANO, pair: null, stack_days: 5, t: P[0]!.t, dvv: comb.map((c) => Number(c.dvv.toFixed(5))), cc: comb.map((c) => Number(c.cc.toFixed(4))), err: comb.map((c) => Number(c.err.toFixed(5))), pairs: P };
}

function ccf(pair: string) {
  const lags = Array.from({ length: 121 }, (_, i) => -30 + i * 0.5);
  const days = dvvDays.slice(-30);
  return {
    volcano: VOLCANO,
    pair,
    lags_s: lags,
    coda_s: [5, 25],
    days: days.map(day),
    windows: days.map((_, i) => (i === 7 ? 0 : 48)),
    matrix: days.map((_, i) => (i === 7 ? null : lags.map((l) => Number((Math.exp(-Math.abs(l) / 8) * Math.cos(l * 2.1 * (1 + (i > 20 ? 0.004 * (i - 20) : 0)))).toFixed(3))))),
  };
}

const rules = [
  {
    id: "vt-rsam-unrest",
    display_name: "VT swarm with rising RSAM",
    description: "",
    enabled: true,
    severity: "high",
    match: "all",
    hold_h: 2,
    conditions: [
      { input: { kind: "event_rate", types: ["VTA", "VTB"] }, measure: "count", window_h: 24, op: ">=", value: 30 },
      { input: { kind: "rsam", station: "XX.ST01" }, measure: "ratio", window_h: 6, baseline_h: 72, op: ">", value: 2 },
    ],
  },
  {
    id: "deep-pressurisation",
    display_name: "Pressurisation",
    description: "",
    enabled: false,
    severity: "medium",
    match: "at_least",
    at_least: 2,
    hold_h: 0,
    conditions: [
      { input: { kind: "so2_flux" }, measure: "mean", window_h: 72, op: "<", value: 150 },
      { input: { kind: "tilt" }, measure: "rate", window_h: 168, op: ">", value: 0.5 },
      { input: { kind: "dvv" }, measure: "last", window_h: 24, op: "<", value: -0.1 },
    ],
  },
];
const entry = { scope: VOLCANO, version: 3, doc: { rules }, updated_by: "reviewer@example.org", updated_at: iso(NOW - 3 * DAY), note: "Add pressurisation" };
const history = {
  versions: [
    entry,
    { scope: VOLCANO, version: 2, doc: { rules: [rules[0]] }, updated_by: "reviewer@example.org", updated_at: iso(NOW - 9 * DAY), note: "Hold two hours" },
    { scope: VOLCANO, version: 1, doc: { rules: [{ ...rules[0], hold_h: 0 }] }, updated_by: "analyst@example.org", updated_at: iso(NOW - 20 * DAY), note: "" },
  ],
};
const criteriaInputs = {
  kinds: [
    { kind: "event_rate", unit: "events/h", source: "events", station: "none", count: true, bin_s: 3600 },
    { kind: "rsam", unit: "counts", source: "fdsnws", station: "required", count: false },
    { kind: "dr", unit: "cm²", source: "fdsnws", station: "required", count: false, waves: ["surface", "body"] },
    { kind: "so2_flux", unit: "t/d", source: "gas", station: "none", count: false },
    { kind: "tilt", unit: "µrad", source: "deformation", station: "optional", count: false },
    { kind: "family_rate", unit: "events/h", source: "similarity", station: "none", count: true, bin_s: 3600 },
    { kind: "dvv", unit: "%", source: "forecast", station: "none", count: false },
  ],
  stations: ["XX.ST01", "XX.ST03", "XX.ST04"],
  tilt_stations: ["ST02"],
  pairs: PAIRS,
  event_types: ["LF", "MP", "VTA", "VTB"],
  families: ["fam-a", "fam-b"],
  sources: { events: "ok", fdsnws: "ok", gas: "ok", deformation: "ok", similarity: "not_configured", forecast: "ok" },
};
const criteriaState = {
  at: iso(NOW),
  rules: [
    { volcano: VOLCANO, rule: rules[0], firing: true, incomplete: false, at: iso(NOW), last_fired_at: iso(NOW), conditions: [{ value: 41, met: true, no_data: false }, { value: 2.6, met: true, no_data: false }] },
    { volcano: VOLCANO, rule: rules[1], firing: false, incomplete: true, at: iso(NOW), last_fired_at: null, conditions: [{ value: 212, met: false, no_data: false }, { value: 0.8, met: true, no_data: false }, { value: null, met: false, no_data: true, error: "forecast unavailable" }] },
  ],
};

/** The back-test of the first rule over the last 30 days, hourly: one episode two days ago. */
export function backtest(nConditions = 2) {
  const start = NOW - 30 * DAY;
  const times = Array.from({ length: 30 * 24 }, (_, i) => start + (i + 1) * H);
  const on = (i: number) => i > 30 * 24 - 60 && i < 30 * 24 - 30;
  const values = (k: number) => times.map((_, i) => (k === 0 ? Math.round(12 + 8 * Math.abs(wobble(i / 6)) + (on(i) ? 30 : 0)) : Number((1 + 0.3 * wobble(i / 5) + (on(i) ? 1.8 : 0)).toFixed(3))));
  const cond = (k: number) => {
    const v = values(k % 2);
    const thr = k % 2 === 0 ? 30 : 2;
    return { values: v, met: v.map((x) => x >= thr), series: { t: times.map(iso), v: times.map((_, i) => (k % 2 === 0 ? Math.round(1 + 2 * Math.abs(wobble(i)) + (on(i) ? 2 : 0)) : 120 + 20 * wobble(i / 3) + (on(i) ? 200 : 0))), unit: k % 2 === 0 ? "events" : "counts", bin_s: k % 2 === 0 ? 3600 : 0 } };
  };
  const fired = times.map((_, i) => on(i) && i > 30 * 24 - 58);
  const first = fired.indexOf(true);
  const last = fired.lastIndexOf(true);
  return {
    volcano: VOLCANO,
    start: iso(start),
    end: iso(NOW),
    step_s: 3600,
    times: times.map(iso),
    fired,
    episodes: [{ start: iso(times[first]!), end: iso(times[last + 1]!), steps: last - first + 1, peak: nConditions }],
    conditions: Array.from({ length: nConditions }, (_, k) => cond(k)),
    summary: { episodes: 1, hours_firing: last - first + 1, first_fired_at: iso(times[first]!), last_fired_at: iso(times[last]!) },
  };
}

function seismicity() {
  const days = Array.from({ length: 91 }, (_, i) => NOW - (90 - i) * DAY);
  const n = (i: number, k: number) => Math.max(0, Math.round(3 + 3 * wobble(i + k) + (i > 75 ? (i - 75) * (k + 1) : 0)));
  return { volcano: VOLCANO, timezone: "UTC", bin: "day", bins: days.map((d) => `${day(d)}T00:00:00Z`), types: ["VTA", "VTB", "LF"], counts: { VTA: days.map((_, i) => n(i, 0)), VTB: days.map((_, i) => n(i, 1)), LF: days.map((_, i) => n(i, 2)) }, total: { counts: days.map((_, i) => n(i, 0) + n(i, 1) + n(i, 2)) } };
}

function tilt() {
  const days = Array.from({ length: 91 }, (_, i) => NOW - (90 - i) * DAY);
  return { station: "ST02", t: days.map((d) => `${day(d)}T12:00:00Z`), radial: days.map((_, i) => (i === 40 ? null : Number((0.05 * i + 0.3 * wobble(i) + (i > 75 ? 0.4 * (i - 75) : 0)).toFixed(3)))), radial_rate: 0.42 };
}

/** The response for a request, or null when the path belongs to none of these services. */
export function forecastApi(url: string, method = "GET"): Response | null {
  const [path, query = ""] = url.split("?") as [string, string?];
  const q = new URLSearchParams(query);
  if (path.startsWith("/api/forecast/v1/")) {
    const rest = path.slice("/api/forecast/v1".length);
    if (method === "POST" && rest === "/ffm/preview") return json({ volcano: VOLCANO, input: { kind: "event_rate" }, params, result: ffmResult() });
    if (method === "POST" && rest === "/ffm/fits") return json(storedFit, 201);
    if (method === "POST" && rest === "/dvv/recompute") return json({ volcano: VOLCANO, from: day(NOW - 60 * DAY), requested_by: "reviewer@example.org" }, 202);
    if (method === "DELETE" && rest.startsWith("/ffm/fits/")) return json(null, 204);
    if (rest === "/volcanoes") return json(volcanoes);
    if (rest === "/inputs") return json(inputs);
    if (rest === "/ffm/fits") return json({ fits: q.get("volcano") === VOLCANO ? [fitSummary] : [] });
    if (rest === `/ffm/fits/${FIT_ID}`) return json(storedFit);
    if (rest === "/dvv/pairs") return json({ volcano: VOLCANO, noise: NOISE, pairs: [pairOut(0), pairOut(1)] });
    if (rest === "/dvv/series") return json(dvvSeries());
    if (rest === "/dvv/ccf") return json(ccf(q.get("pair") ?? PAIRS[0]!));
    return json({ error: `${rest} not found` }, 404);
  }
  if (path.startsWith("/api/alarms/v1/criteria")) {
    const rest = path.slice("/api/alarms/v1".length);
    if (method === "POST" && rest === "/criteria-backtest") return json(backtest());
    if (rest === `/criteria/${VOLCANO}`) return json(entry);
    if (rest === `/criteria/${VOLCANO}/history`) return json(history);
    if (rest.startsWith("/criteria/") && rest.endsWith("/history")) return json({ versions: [] });
    if (rest.startsWith("/criteria/")) return json({ error: "no settings" }, 404);
    if (rest === "/criteria-inputs") return json(criteriaInputs);
    if (rest === "/criteria-state") return json(q.get("volcano") === VOLCANO ? criteriaState : { at: iso(NOW), rules: [] });
    return null;
  }
  return null;
}

/** Events seismicity and deformation tilt for the dv/v context panels. */
export function contextApi(url: string): Response | null {
  const path = url.split("?")[0]!;
  if (path === "/api/events/v1/seismicity") return json(seismicity());
  if (path === "/api/events/v1/volcanoes") return json({ volcanoes: volcanoes.volcanoes.map((v) => ({ id: v.id, display_name: v.display_name })) });
  if (path === "/api/deformation/v1/tilt/stations") return json({ stations: [{ name: "//deformation.openkaldera.org/tilt/ST02", station: "ST02", azimuth_x_deg: 0, radial_azimuth_deg: 120, distance_m: 2400, temperature_coefficient: 0, live: null }] });
  if (path === "/api/deformation/v1/tilt/series") return json(tilt());
  return null;
}
