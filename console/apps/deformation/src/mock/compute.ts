/**
 * What the deformation service computes from its solutions: velocities, baselines, tilt products, EDM line rates,
 * the summary and Mogi runs. The browser preview runs it on the synthetic data with the same model code.
 */
import { MockError, resourceName } from "@openkaldera/sdk";
import type { Baseline, BaselineSeries, Change, DeformationEvent, EdmLine, EdmMeasurement, Summary, TiltSeries, Velocity, VelocitiesResponse } from "../api/schemas";
import { REFERENCE_GLOBAL, REMOVABLE, type Removable } from "../api/schemas";
import { fitComponent, MIN_FIT_DAYS, MS_PER_DAY, removeModel, robustOutliers } from "./science/fit";
import { azimuth, distance, fromLocal, radialTangential } from "../model/geo";
import { DEFAULT_BOUNDS, fitMogi } from "./science/mogi";
import { EDM_LINES, GNSS, HISTORY_DAYS, TILT, VOLCANO } from "./network";
import { deformationStore, type StoredEvent, type StoredModel } from "./state";
import { epochOf, edmSeries, relativeSeries, summitLocal, tiltSeries, type RawSeries } from "./synth";

export type Window = { from: number; to: number };
const iso = (t: number) => new Date(t).toISOString();
const name = (type: string, ...ids: string[]) => resourceName(type, ...ids) ?? `//deformation.openkaldera.org/${ids.join("/")}`;

export function parseWindow(q: URLSearchParams, now: number): Window {
  const to = q.get("to") ? Date.parse(q.get("to")!) : now;
  const from = q.get("from") ? Date.parse(q.get("from")!) : to - 90 * MS_PER_DAY;
  if (!Number.isFinite(from) || !Number.isFinite(to)) throw new MockError(400, "from and to must be RFC 3339 dates");
  if (from >= to) throw new MockError(400, "from must be before to");
  if (to - from > (HISTORY_DAYS + 5) * MS_PER_DAY) throw new MockError(400, `the window may span at most ${HISTORY_DAYS} days`);
  return { from, to };
}

export function checkReference(ref: string | null): string {
  const r = ref || "REF1";
  if (r !== REFERENCE_GLOBAL && !GNSS.some((g) => g.code === r)) throw new MockError(400, `unknown reference ${r}: ${REFERENCE_GLOBAL} or a station code`);
  return r;
}

export function materialise(e: StoredEvent, now: number): DeformationEvent {
  const at = e.at ?? iso(epochOf(now, e.offset_days ?? 0) - MS_PER_DAY / 2 + (e.offset_hours ?? 0) * 3_600_000);
  const { offset_days: _d, offset_hours: _h, ...rest } = e;
  return { ...rest, at, name: name("deformation_event", e.id) };
}

export const allEvents = (now: number) => deformationStore.get().events.map((e) => materialise(e, now)).sort((a, b) => a.at.localeCompare(b.at));

/** Epochs of the offsets a fit of this station (in this reference frame) estimates. */
function stepsFor(codes: string[], now: number): { at: number; id: string }[] {
  return allEvents(now)
    .filter((e) => e.step && (e.stations.length === 0 || e.stations.some((s) => codes.includes(s))))
    .map((e) => ({ at: Date.parse(e.at), id: e.id }));
}

function slice(s: RawSeries, w: Window): RawSeries {
  const keep = s.t.map((t) => t >= w.from && t <= w.to);
  const pick = (a: number[]) => a.filter((_, i) => keep[i]);
  return { t: pick(s.t), e: pick(s.e), n: pick(s.n), u: pick(s.u), se: pick(s.se), sn: pick(s.sn), su: pick(s.su) };
}

export function outliersOf(s: RawSeries): boolean[] {
  const e = robustOutliers(s.e);
  const n = robustOutliers(s.n);
  const u = robustOutliers(s.u);
  return s.t.map((_, i) => e[i]! || n[i]! || u[i]!);
}

/** Final products arrive about two weeks after the day; until then the day is solved with rapid products. */
export const RAPID_DAYS = 13;

export const PROCESSING = (now: number) => ({
  engine: "PRIDE PPP-AR",
  engine_version: "3.1.2",
  mode: "static" as const,
  session_hours: 24,
  products: { orbits: "rapid", clocks: "rapid", biases: "rapid (OSB)", source: "IGS analysis centre mirror" },
  reference_frame: REFERENCE_GLOBAL,
  processed_at: iso(epochOf(now, 0) - 6 * 3_600_000),
  simulated: false,
});

export const parseRemove = (q: URLSearchParams): Removable[] => {
  const parts = (q.get("remove") ?? "").split(",").filter(Boolean);
  const bad = parts.filter((p) => !(REMOVABLE as readonly string[]).includes(p));
  if (bad.length) throw new MockError(400, `remove takes trend, seasonal and steps, not ${bad.join(", ")}`);
  return [...new Set(parts)] as Removable[];
};

export function solutions(code: string, reference: string, w: Window, now: number, remove: Removable[] = []) {
  const full = relativeSeries(code, reference, now);
  if (!full) throw new MockError(404, `no station ${code}`);
  const s = slice(full, w);
  const r1 = (v: number) => Math.round(v * 100) / 100;
  const outlier = outliersOf(s);
  const keep = outlier.map((o) => !o);
  const steps = stepsFor(reference === REFERENCE_GLOBAL ? [code] : [code, reference], now);
  const opts = { seasonal: true, steps: steps.map((x) => x.at) };
  const rm = { trend: remove.includes("trend"), seasonal: remove.includes("seasonal"), steps: remove.includes("steps") };
  const comp = (y: number[], sig: number[]) => {
    const fit = s.t.length >= 10 ? fitComponent(s.t, y, sig, opts, keep) : null;
    const base = y.find((_, i) => keep[i]) ?? 0;
    const shown = removeModel(s.t, y, fit, rm).map((v) => v - base);
    const fitted = fit ? removeModel(s.t, s.t.map((t) => fit.at(t)), fit, rm).map((v) => v - base) : [];
    return { fit, shown, fitted };
  };
  const ce = comp(s.e, s.se);
  const cn = comp(s.n, s.sn);
  const cu = comp(s.u, s.su);
  return {
    name: name("deformation_station", code),
    station: code,
    reference,
    sampling: "daily" as const,
    processing: { ...PROCESSING(now), ...(s.t.length && (now - s.t[s.t.length - 1]!) / MS_PER_DAY > RAPID_DAYS ? { products: { orbits: "final", clocks: "final", biases: "final (OSB)", source: "IGS analysis centre mirror" } } : {}) },
    removed: remove,
    fitted_e: ce.fitted.map(r1),
    fitted_n: cn.fitted.map(r1),
    fitted_u: cu.fitted.map(r1),
    steps: (ce.fit?.steps ?? []).map((st, k) => ({ event_id: steps.find((x) => x.at === st.at)?.id ?? "", at: iso(st.at), e: r1(st.size), n: r1(cn.fit?.steps[k]?.size ?? 0), u: r1(cu.fit?.steps[k]?.size ?? 0) })),
    t: s.t.map(iso),
    e: ce.shown.map(r1),
    n: cn.shown.map(r1),
    u: cu.shown.map(r1),
    se: s.se.map(r1),
    sn: s.sn.map(r1),
    su: s.su.map(r1),
    outlier,
    ...quality(code, s.t, now),
  };
}

/** Per-day solution quality from the PPP-AR run (sample values, steady per station and day). */
function quality(code: string, t: number[], now: number) {
  const q = t.map((tm) => {
    const D = Math.floor(tm / MS_PER_DAY);
    const h = (k: string) => {
      let x = 2166136261;
      for (const c of `${code}|${D}|${k}`) x = Math.imul(x ^ c.charCodeAt(0), 16777619);
      return (x >>> 0) / 4294967296;
    };
    return { product: (now - tm) / MS_PER_DAY <= RAPID_DAYS ? ("rapid" as const) : ("final" as const), fix: Math.round((0.86 + 0.13 * h("f")) * 100) / 100, rms: Math.round((5 + 4 * h("r")) * 10) / 10, sats: 18 + Math.floor(h("s") * 12), ep: 2860 - Math.floor(h("e") ** 4 * 400) };
  });
  return { product: q.map((x) => x.product), fix_rate: q.map((x) => x.fix), rms_mm: q.map((x) => x.rms), satellites: q.map((x) => x.sats), epochs: q.map((x) => x.ep) };
}

function corr(a: number[], b: number[]): number {
  const n = a.length;
  if (n < 3) return 0;
  const ma = a.reduce((x, y) => x + y, 0) / n;
  const mb = b.reduce((x, y) => x + y, 0) / n;
  let sab = 0;
  let saa = 0;
  let sbb = 0;
  for (let i = 0; i < n; i++) {
    sab += (a[i]! - ma) * (b[i]! - mb);
    saa += (a[i]! - ma) ** 2;
    sbb += (b[i]! - mb) ** 2;
  }
  return saa > 0 && sbb > 0 ? sab / Math.sqrt(saa * sbb) : 0;
}

export function velocity(code: string, reference: string, w: Window, seasonal: boolean, now: number): Velocity | "too_few_epochs" | "no_data" {
  const full = relativeSeries(code, reference, now);
  if (!full) return "no_data";
  const s = slice(full, w);
  if (s.t.length === 0) return "no_data";
  if (s.t.length < MIN_FIT_DAYS * 0.6 || s.t[s.t.length - 1]! - s.t[0]! < (MIN_FIT_DAYS - 1) * MS_PER_DAY) return "too_few_epochs";
  const keep = outliersOf(s).map((o) => !o);
  const steps = stepsFor(reference === REFERENCE_GLOBAL ? [code] : [code, reference], now);
  const opts = { seasonal, steps: steps.map((x) => x.at) };
  const fe = fitComponent(s.t, s.e, s.se, opts, keep);
  const fn = fitComponent(s.t, s.n, s.sn, opts, keep);
  const fu = fitComponent(s.t, s.u, s.su, opts, keep);
  if (!fe || !fn || !fu) return "too_few_epochs";
  const re = s.t.map((t, i) => s.e[i]! - fe.at(t));
  const rn = s.t.map((t, i) => s.n[i]! - fn.at(t));
  const r2 = (v: number) => Math.round(v * 100) / 100;
  const days = Math.max(1, Math.round((w.to - w.from) / MS_PER_DAY));
  const g = GNSS.find((x) => x.code === code)!;
  const rt = radialTangential({ e: fe.rate, n: fn.rate }, summitLocal(g), { e: 0, n: 0 });
  return {
    name: name("deformation_station", code),
    station: code,
    ve: r2(fe.rate),
    vn: r2(fn.rate),
    vu: r2(fu.rate),
    se: r2(fe.rateSigma),
    sn: r2(fn.rateSigma),
    su: r2(fu.rateSigma),
    corr_en: r2(corr(re.filter((_, i) => keep[i]), rn.filter((_, i) => keep[i]))),
    radial: r2(rt.radial),
    tangential: r2(rt.tangential),
    n_epochs: s.t.length,
    coverage: Math.min(1, r2(s.t.length / days)),
    wrms_e: r2(fe.wrms),
    wrms_n: r2(fn.wrms),
    wrms_u: r2(fu.wrms),
    steps: fe.steps.map((st, k) => ({ event_id: steps.find((x) => x.at === st.at)?.id ?? "", at: iso(st.at), e: r2(st.size), n: r2(fn.steps[k]?.size ?? 0), u: r2(fu.steps[k]?.size ?? 0) })),
  };
}

export function velocities(reference: string, w: Window, seasonal: boolean, now: number, only?: string[]): VelocitiesResponse {
  const out: VelocitiesResponse = { processing: PROCESSING(now), from: iso(w.from), to: iso(w.to), reference, seasonal, velocities: [], skipped: [] };
  for (const g of GNSS) {
    if (only && !only.includes(g.code)) continue;
    if (g.code === reference) {
      out.skipped.push({ station: g.code, reason: "reference_station" });
      continue;
    }
    const v = velocity(g.code, reference, w, seasonal, now);
    if (typeof v === "string") out.skipped.push({ station: g.code, reason: v });
    else out.velocities.push(v);
  }
  return out;
}

const pairs = () => GNSS.flatMap((a, i) => GNSS.slice(i + 1).map((b) => [a, b] as const));
const position = (code: string) => {
  const g = GNSS.find((x) => x.code === code)!;
  const p = summitLocal(g);
  return { e: p.e, n: p.n, u: g.height };
};

export function baselineSeriesRaw(a: string, b: string, w: Window, now: number) {
  const sa = relativeSeries(a, REFERENCE_GLOBAL, now)!;
  const sb = relativeSeries(b, REFERENCE_GLOBAL, now)!;
  const pa = position(a);
  const pb = position(b);
  const at = new Map(sb.t.map((t, i) => [t, i]));
  const t: number[] = [];
  const len: number[] = [];
  const sig: number[] = [];
  const L0 = Math.hypot(pb.e - pa.e, pb.n - pa.n, pb.u - pa.u);
  const ue = (pb.e - pa.e) / L0;
  const un = (pb.n - pa.n) / L0;
  const uu = (pb.u - pa.u) / L0;
  sa.t.forEach((ti, i) => {
    const j = at.get(ti);
    if (j === undefined || ti < w.from || ti > w.to) return;
    const de = pb.e - pa.e + (sb.e[j]! - sa.e[i]!) / 1000;
    const dn = pb.n - pa.n + (sb.n[j]! - sa.n[i]!) / 1000;
    const du = pb.u - pa.u + (sb.u[j]! - sa.u[i]!) / 1000;
    t.push(ti);
    len.push(Math.hypot(de, dn, du));
    sig.push(Math.sqrt((sa.se[i]! ** 2 + sb.se[j]! ** 2) * ue * ue + (sa.sn[i]! ** 2 + sb.sn[j]! ** 2) * un * un + (sa.su[i]! ** 2 + sb.su[j]! ** 2) * uu * uu));
  });
  const first = len[0] ?? L0;
  return { t, dl: len.map((l) => Math.round((l - first) * 1e5) / 100), sdl: sig.map((s) => Math.round(s * 100) / 100), length: first };
}

export function baselineId(a: string, b: string): string {
  return `${a}-${b}`;
}

export function parseBaselineId(id: string): [string, string] {
  const [a, b] = id.split("-");
  if (!a || !b || a === b || !GNSS.some((g) => g.code === a) || !GNSS.some((g) => g.code === b)) throw new MockError(404, `no baseline ${id}`);
  return [a, b];
}

export function baselineSeries(id: string, w: Window, now: number): BaselineSeries {
  const [a, b] = parseBaselineId(id);
  const s = baselineSeriesRaw(a, b, w, now);
  return { name: name("deformation_baseline", id), id, a, b, length_m: Math.round(s.length * 1000) / 1000, t: s.t.map(iso), dl: s.dl, sdl: s.sdl };
}

export function baselines(w: Window, now: number): Baseline[] {
  const out: Baseline[] = [];
  for (const [ga, gb] of pairs()) {
    const s = baselineSeriesRaw(ga.code, gb.code, w, now);
    if (s.t.length < 10) continue;
    const keep = robustOutliers(s.dl).map((o) => !o);
    const fit = fitComponent(s.t, s.dl, s.sdl, { seasonal: false, steps: stepsFor([ga.code, gb.code], now).map((x) => x.at) }, keep);
    if (!fit) continue;
    const id = baselineId(ga.code, gb.code);
    const r2 = (v: number) => Math.round(v * 100) / 100;
    out.push({ name: name("deformation_baseline", id), id, a: ga.code, b: gb.code, length_m: Math.round(s.length * 1000) / 1000, rate: r2(fit.rate), rate_sigma: r2(fit.rateSigma), change_mm: r2(fit.at(s.t[s.t.length - 1]!, { trend: true }) - fit.at(s.t[0]!, { trend: true })), n_epochs: s.t.length });
  }
  return out;
}

export function tiltStations() {
  return TILT.map((c) => {
    const g = GNSS.find((x) => x.code === c.code)!;
    const at = summitLocal(g);
    return {
      name: name("deformation_station", c.code),
      station: c.code,
      azimuth_x_deg: c.azimuth_x_deg,
      radial_azimuth_deg: Math.round(azimuth({ e: 0, n: 0 }, at) * 10) / 10,
      distance_m: Math.round(distance({ e: 0, n: 0 }, at)),
      temperature_coefficient: c.temperature_coefficient,
      live: c.live,
    };
  });
}

export function tilt(code: string, w: Window, now: number): TiltSeries {
  const raw = tiltSeries(code, now);
  const st = tiltStations().find((s) => s.station === code);
  if (!raw || !st) throw new MockError(404, `no tilt product for ${code}`);
  const ax = (st.azimuth_x_deg * Math.PI) / 180;
  const g = GNSS.find((x) => x.code === code)!;
  const at = summitLocal(g);
  const idx = raw.t.map((t, i) => [t, i] as const).filter(([t]) => t >= w.from && t <= w.to).map(([, i]) => i);
  const r2 = (v: number) => Math.round(v * 1000) / 1000;
  const x = idx.map((i) => raw.x[i]!);
  const y = idx.map((i) => raw.y[i]!);
  const en = idx.map((i) => ({ e: raw.x[i]! * Math.sin(ax) + raw.y[i]! * Math.cos(ax), n: raw.x[i]! * Math.cos(ax) - raw.y[i]! * Math.sin(ax) }));
  const rt = en.map((v) => radialTangential(v, at, { e: 0, n: 0 }));
  const t = idx.map((i) => raw.t[i]!);
  const radial = rt.map((v) => v.radial);
  const fit = t.length >= 10 ? fitComponent(t, radial, radial.map(() => 0.15), { seasonal: false, steps: [] }) : null;
  return {
    name: name("deformation_station", code),
    station: code,
    t: t.map(iso),
    x: x.map(r2),
    y: y.map(r2),
    east: en.map((v) => r2(v.e)),
    north: en.map((v) => r2(v.n)),
    radial: radial.map(r2),
    tangential: rt.map((v) => r2(v.tangential)),
    temperature: idx.map((i) => Math.round(raw.temperature[i]! * 10) / 10),
    radial_rate: fit ? r2(fit.rate / 365.25) : 0,
    radial_rate_sigma: fit ? r2(fit.rateSigma / 365.25) : 0,
  };
}

export function edmMeasurements(lineId: string, now: number, w?: Window): EdmMeasurement[] {
  const line = EDM_LINES.find((l) => l.id === lineId);
  if (!line) throw new MockError(404, `no EDM line ${lineId}`);
  const st = deformationStore.get();
  const deleted = new Set(st.deleted);
  const sample: EdmMeasurement[] = edmSeries(lineId, now)
    .filter((m) => !deleted.has(m.id))
    .map((m) => ({
      name: name("edm_measurement", lineId, m.id),
      id: m.id,
      line_id: lineId,
      measured_at: iso(m.t),
      distance_m: Math.round(m.distance * 10000) / 10000,
      sigma_mm: Math.round(m.sigma * 10) / 10,
      temperature_c: Math.round(m.temperature * 10) / 10,
      pressure_hpa: Math.round(m.pressure * 10) / 10,
      campaign: m.campaign,
      notes: "",
      recorded_by: "analyst@kaldera.local",
      source: "simulation" as const,
    }));
  const added = st.measurements.filter((m) => m.line_id === lineId).map((m) => ({ ...m, name: name("edm_measurement", lineId, m.id) }));
  return [...sample, ...added]
    .filter((m) => !w || (Date.parse(m.measured_at) >= w.from && Date.parse(m.measured_at) <= w.to))
    .sort((a, b) => a.measured_at.localeCompare(b.measured_at));
}

export function edmLines(w: Window, now: number): EdmLine[] {
  return EDM_LINES.map((l) => {
    const all = edmMeasurements(l.id, now);
    const inWin = all.filter((m) => Date.parse(m.measured_at) >= w.from && Date.parse(m.measured_at) <= w.to);
    const b = summitLocal(l.benchmark);
    const r = summitLocal(l.reflector);
    const t = inWin.map((m) => Date.parse(m.measured_at));
    const d = inWin.map((m) => (m.distance_m - (inWin[0]?.distance_m ?? 0)) * 1000);
    const fit = inWin.length >= 3 ? fitComponent(t, d, inWin.map((m) => m.sigma_mm), { seasonal: false, steps: [] }) : null;
    const last = all[all.length - 1];
    return {
      name: name("edm_line", l.id),
      id: l.id,
      title: l.title,
      benchmark: { site_id: l.benchmark.site_id, name: l.benchmark.name, lon: l.benchmark.lon, lat: l.benchmark.lat, height_m: l.benchmark.height },
      reflector: { site_id: l.reflector.site_id, name: l.reflector.name, lon: l.reflector.lon, lat: l.reflector.lat, height_m: l.reflector.height },
      length_m: Math.round((last?.distance_m ?? Math.hypot(r.e - b.e, r.n - b.n)) * 1000) / 1000,
      azimuth_deg: Math.round(azimuth(b, r) * 10) / 10,
      last_measured_at: last?.measured_at ?? null,
      measurements: inWin.length,
      change_mm: inWin.length >= 2 ? Math.round(d[d.length - 1]! * 10) / 10 : null,
      rate_mm_per_day: fit ? Math.round((fit.rate / 365.25) * 100) / 100 : null,
    };
  });
}

/** Weighted mean outward (radial) velocity of the monitoring stations: the inflation index. */
function radialIndex(v: Velocity[]): { rate: number; sigma: number; n: number } {
  let sw = 0;
  let s = 0;
  let n = 0;
  for (const x of v) {
    const g = GNSS.find((q) => q.code === x.station);
    if (!g || g.role !== "monitoring") continue;
    const at = summitLocal(g);
    const r = radialTangential({ e: x.ve, n: x.vn }, at, { e: 0, n: 0 }).radial;
    const sig = Math.hypot(x.se, x.sn) / Math.SQRT2;
    sw += 1 / sig ** 2;
    s += r / sig ** 2;
    n++;
  }
  return n ? { rate: s / sw, sigma: Math.sqrt(1 / sw), n } : { rate: 0, sigma: 0, n: 0 };
}

export function classify(rate: number, sigma: number, n: number): Summary["state"] {
  if (n < 3) return "unknown";
  if (rate > 2 * sigma && rate > 3) return "inflating";
  if (rate < -2 * sigma && rate < -3) return "deflating";
  return "stable";
}

export function stationStates(now: number) {
  return GNSS.map((g) => {
    const s = relativeSeries(g.code, REFERENCE_GLOBAL, now)!;
    const last = s.t[s.t.length - 1] ?? null;
    const age = last === null ? Infinity : (now - last) / MS_PER_DAY;
    const state: "reporting" | "late" | "stopped" = age <= 2 ? "reporting" : age <= 7 ? "late" : "stopped";
    return { g, first: s.t[0] ?? null, last, state };
  });
}

export function summary(w: Window, reference: string, now: number): Summary {
  const cur = velocities(reference, w, false, now);
  const len = w.to - w.from;
  const prevW = { from: w.from - len, to: w.from };
  const prev = prevW.from >= epochOf(now, -HISTORY_DAYS) ? velocities(reference, prevW, false, now) : null;
  const ri = radialIndex(cur.velocities);
  const rp = prev ? radialIndex(prev.velocities) : null;
  const state = classify(ri.rate, ri.sigma, ri.n);
  const previous = rp ? classify(rp.rate, rp.sigma, rp.n) : "unknown";
  const mon = cur.velocities.filter((v) => GNSS.find((g) => g.code === v.station)?.role === "monitoring");
  const up = [...mon].sort((a, b) => b.vu - a.vu)[0];
  const bl = baselines(w, now).filter((b) => GNSS.find((g) => g.code === b.a)?.role === "monitoring" && GNSS.find((g) => g.code === b.b)?.role === "monitoring");
  const ext = [...bl].sort((a, b) => (state === "deflating" ? a.rate - b.rate : b.rate - a.rate))[0];
  const tl = tilt(TILT[0]!.code, w, now);
  // Inflation shortens lines to the summit: quote the fastest shortening (lengthening when deflating).
  const edm = edmLines(w, now).filter((l) => l.rate_mm_per_day !== null).sort((a, b) => (state === "deflating" ? b.rate_mm_per_day! - a.rate_mm_per_day! : a.rate_mm_per_day! - b.rate_mm_per_day!))[0];
  const sts = stationStates(now);
  const latest = Math.max(...sts.map((s) => s.last ?? 0));
  const changes: Change[] = [];
  const blank = { station: null, value: null, previous: null, event_id: null, title: null, at: null };
  if (rp && previous !== state) changes.push({ ...blank, kind: "state_changed", value: ri.rate, previous: rp.rate });
  else if (rp && Math.abs(ri.rate - rp.rate) > 2 * Math.hypot(ri.sigma, rp.sigma)) changes.push({ ...blank, kind: ri.rate > rp.rate ? "rate_up" : "rate_down", value: ri.rate, previous: rp.rate });
  for (const s of sts) {
    if (s.state === "stopped") changes.push({ ...blank, kind: "station_stopped", station: s.g.code, at: s.last ? iso(s.last) : null });
    else if (s.state === "late") changes.push({ ...blank, kind: "station_late", station: s.g.code, at: s.last ? iso(s.last) : null });
  }
  for (const e of allEvents(now).filter((e) => Date.parse(e.at) >= w.from && Date.parse(e.at) <= w.to).slice(-4).reverse()) {
    changes.push({ ...blank, kind: "event", event_id: e.id, title: e.title, at: e.at, station: e.stations[0] ?? null });
  }
  const pm = deformationStore.get().models.find((m) => m.preferred);
  if (pm && Date.parse(pm.created_at) >= w.from) changes.push({ ...blank, kind: "model_preferred", title: pm.title, at: pm.created_at, value: pm.source.dv_m3_per_yr });
  const r2 = (v: number) => Math.round(v * 100) / 100;
  return {
    from: iso(w.from),
    to: iso(w.to),
    reference,
    state,
    previous_state: previous,
    radial_rate: ri.n ? r2(ri.rate) : null,
    radial_sigma: ri.n ? r2(ri.sigma) : null,
    uplift: up ? { station: up.station, rate: up.vu, sigma: up.su } : null,
    extension: ext ? { baseline: ext.id, a: ext.a, b: ext.b, rate: ext.rate, sigma: ext.rate_sigma } : null,
    tilt: tl.t.length ? { station: tl.station, rate: tl.radial_rate, sigma: tl.radial_rate_sigma } : null,
    edm: edm ? { line: edm.id, rate_mm_per_day: edm.rate_mm_per_day! } : null,
    stations: { total: sts.length, reporting: sts.filter((s) => s.state === "reporting").length, late: sts.filter((s) => s.state === "late").length, stopped: sts.filter((s) => s.state === "stopped").length },
    latest_epoch: latest > 0 ? iso(latest) : null,
    changes,
  };
}

export type ModelInput = { title?: unknown; notes?: unknown; from?: unknown; to?: unknown; reference?: unknown; stations?: unknown; depth_min_km?: unknown; depth_max_km?: unknown };

export function runModel(body: ModelInput, now: number, actor: string): StoredModel {
  const q = new URLSearchParams();
  if (typeof body.from === "string") q.set("from", body.from);
  if (typeof body.to === "string") q.set("to", body.to);
  const w = parseWindow(q, now);
  if (w.to - w.from < MIN_FIT_DAYS * MS_PER_DAY) throw new MockError(400, `the window must span at least ${MIN_FIT_DAYS} days`);
  const reference = checkReference(typeof body.reference === "string" ? body.reference : null);
  const dmin = typeof body.depth_min_km === "number" ? body.depth_min_km : DEFAULT_BOUNDS.depthMin / 1000;
  const dmax = typeof body.depth_max_km === "number" ? body.depth_max_km : DEFAULT_BOUNDS.depthMax / 1000;
  if (!(dmin >= 0.2 && dmax <= 20 && dmax - dmin >= 0.5)) throw new MockError(400, "depth bounds must lie within 0.2–20 km and span at least 0.5 km");
  const wanted = Array.isArray(body.stations) && body.stations.length ? body.stations.map(String) : GNSS.filter((g) => g.role === "monitoring").map((g) => g.code);
  const unknown = wanted.filter((s) => !GNSS.some((g) => g.code === s));
  if (unknown.length) throw new MockError(400, `unknown stations: ${unknown.join(", ")}`);
  const v = velocities(reference, w, false, now, wanted.filter((s) => s !== reference)).velocities;
  if (v.length < 3) throw new MockError(422, "a Mogi fit needs velocities at three stations or more in the window");
  const obs = v.map((x) => {
    const at = summitLocal(GNSS.find((g) => g.code === x.station)!);
    return { station: x.station, e: at.e, n: at.n, ve: x.ve / 1000, vn: x.vn / 1000, vu: x.vu / 1000, se: x.se / 1000, sn: x.sn / 1000, su: x.su / 1000 };
  });
  const fit = fitMogi(obs, { depthMin: dmin * 1000, depthMax: dmax * 1000, radius: DEFAULT_BOUNDS.radius });
  if (!fit) throw new MockError(422, "the fit did not converge");
  const ll = fromLocal({ e: fit.source.e, n: fit.source.n }, VOLCANO);
  const r = (x: number, k = 100) => Math.round(x * k) / k;
  const id = `mdl-${Math.random().toString(36).slice(2, 8)}`;
  const at = iso(now);
  return {
    id,
    title: typeof body.title === "string" && body.title.trim() ? body.title.trim().slice(0, 120) : `Mogi ${iso(w.from).slice(0, 10)} – ${iso(w.to).slice(0, 10)}`,
    notes: typeof body.notes === "string" ? body.notes.slice(0, 2000) : "",
    kind: "mogi",
    method: "Mogi point source in an elastic half-space (Poisson's ratio 0.25); grid search over position and depth, volume change by weighted least squares at each node; 1-sigma from the linearised covariance scaled by the reduced chi-square",
    engine_version: "0.1.0",
    from: iso(w.from),
    to: iso(w.to),
    reference,
    stations: v.map((x) => x.station),
    depth_min_km: dmin,
    depth_max_km: dmax,
    source: {
      lon: r(ll.lon, 1e5),
      lat: r(ll.lat, 1e5),
      east_km: r(fit.source.e / 1000, 1000),
      north_km: r(fit.source.n / 1000, 1000),
      depth_km: r(fit.source.depth / 1000, 1000),
      dv_m3_per_yr: Math.round(fit.source.dv),
      sigma: { east_km: r(fit.sigma.e / 1000, 1000), north_km: r(fit.sigma.n / 1000, 1000), depth_km: r(fit.sigma.depth / 1000, 1000), dv_m3_per_yr: Math.round(fit.sigma.dv) },
    },
    fit: { wrms_mm_yr: r(fit.wrms * 1000), chi2r: r(fit.chi2r), variance_reduction: r(fit.varianceReduction, 1000) },
    observed: v.map((x) => ({ station: x.station, ve: x.ve, vn: x.vn, vu: x.vu, se: x.se, sn: x.sn, su: x.su })),
    predicted: fit.predicted.map((p) => ({ station: p.station, ve: r(p.ve * 1000), vn: r(p.vn * 1000), vu: r(p.vu * 1000) })),
    residuals: v.map((x, i) => {
      const p = fit.predicted[i]!;
      const re = x.ve - p.ve * 1000;
      const rn = x.vn - p.vn * 1000;
      const ru = x.vu - p.vu * 1000;
      return { station: x.station, ve: r(re), vn: r(rn), vu: r(ru), normalised: r(Math.sqrt(((re / x.se) ** 2 + (rn / x.sn) ** 2 + (ru / x.su) ** 2) / 3)) };
    }),
    preferred: false,
    created_by: actor,
    created_at: at,
  };
}

