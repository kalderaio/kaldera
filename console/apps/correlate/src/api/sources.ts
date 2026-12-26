/**
 * What can be put on a board. Each source says where it is measured at a volcano and reads it from the service that
 * owns it, with the person's own permissions. A new sensor's stream appears under `scalar` without any code.
 */
import type { QueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { formatNumber, getLocale } from "@openkaldera/i18n";
import { ApiError, apiFetch, fetchSeries, streamSchema, toColumns, type StreamInfo } from "@openkaldera/sdk";
import { networkDocSchema } from "@openkaldera/registry";
import type { Aggregate, Raw } from "../model/grid";
import type { Lane, Series, Step } from "../model/spec";
import type { CorrelateKey } from "../messages";

const DAY = 86_400;
const list = <T extends z.ZodTypeAny>(item: T) => z.array(item).nullish().transform((v) => v ?? []);
const numbers = list(z.number().nullable());

export type Target = { id: string; label: string; unit?: string };
export type Group = "seismic" | "deformation" | "gas" | "thermal" | "weather" | "other";
export const GROUPS: Group[] = ["seismic", "deformation", "gas", "thermal", "weather", "other"];

type Window = { from: number; to: number; step: Step };
type Reader = <T>(url: string, schema: z.ZodType<T>) => Promise<T>;
export type Source = {
  id: string;
  group: Group;
  label: CorrelateKey;
  unit: string;
  permission: string;
  /** How measurements within a bin become its value. */
  bins: Aggregate;
  /** The finest step it is measured at: a daily product is compared by days. */
  finest: "hour" | "day";
  style: Series["style"];
  scale?: Lane["scale"];
  targets: (read: Reader, volcano: string) => Promise<Target[]>;
  load: (read: Reader, volcano: string, target: string, w: Window, signal?: AbortSignal) => Promise<Raw>;
};

/** A request shared by every series that needs it: earthquake types come in one answer. */
export const reader = (qc: QueryClient): Reader => (url, schema) =>
  qc.fetchQuery({ queryKey: ["correlate", "read", url], queryFn: () => apiFetch(url, schema), staleTime: 60_000 });

const iso = (t: number) => new Date(t * 1000).toISOString();
const qs = (o: Record<string, string | number>) => new URLSearchParams(Object.entries(o).map(([k, v]) => [k, String(v)])).toString();
const at = (time: string) => Date.parse(time) / 1000;

/** Points in time order; what was not measured is left out. */
function raw(points: Iterable<readonly [number, number | null | undefined]>): Raw {
  const kept = [...points].filter((p): p is readonly [number, number] => p[1] != null && Number.isFinite(p[1]) && Number.isFinite(p[0])).sort((a, b) => a[0] - b[0]);
  return { t: kept.map((p) => p[0]), v: kept.map((p) => p[1]) };
}

/** A window in pieces no longer than the service answers at once. */
async function inPieces<T>(w: Window, days: number, one: (from: number, to: number) => Promise<T>): Promise<T[]> {
  const pieces: [number, number][] = [];
  for (let a = w.from; a < w.to; a += days * DAY) pieces.push([a, Math.min(w.to, a + days * DAY)]);
  return Promise.all(pieces.map(([a, b]) => one(a, b)));
}

/** A service that has nothing for the volcano answers 404: that is no data, not a failure. */
const orNone = <T>(p: Promise<T>, none: T): Promise<T> => p.catch((e: unknown) => (e instanceof ApiError && e.status === 404 ? none : Promise.reject(e)));

const E = "/api/events/v1";
const D = "/api/deformation/v1";

const seismicity = z.object({ bins: list(z.string()), counts: z.record(z.string(), numbers), energy_j: z.record(z.string(), numbers), total: z.object({ counts: numbers, energy_j: numbers }) });
const eventTypes = z.object({ types: list(z.object({ code: z.string(), name_en: z.string(), name_id: z.string(), active: z.boolean(), sort: z.number() })) });

const quakeTypes = async (read: Reader): Promise<Target[]> => {
  const { types } = await read(`${E}/event-types`, eventTypes);
  const name = getLocale() === "id" ? "name_id" : "name_en";
  return [{ id: "", label: "" }, ...types.filter((t) => t.active).sort((a, b) => a.sort - b.sort).map((t) => ({ id: t.code, label: t[name] || t.code }))];
};
const quakes = (field: "counts" | "energy_j"): Source["load"] => async (read, volcano, type, w) => {
  const s = await read(`${E}/seismicity?${qs({ volcano, start: iso(w.from), end: iso(w.to), bin: w.step === "hour" ? "hour" : "day" })}`, seismicity);
  // A type without events is not in the answer: none happened.
  const values = type ? s[field][type] : s.total[field];
  return raw(s.bins.map((b, i) => [at(b), values ? values[i] : 0]));
};

/** The volcano's stations, nearest to the summit first, so that a template's first station is the closest one. */
async function stations(read: Reader, volcano: string): Promise<string[]> {
  const doc = await read("/api/registry/v1/network", networkDocSchema);
  const summit = doc.volcanoes.find((v) => v.id === volcano)?.placement;
  const far = (p: { kind: string; lon?: number; lat?: number }) =>
    summit?.kind === "geo" && p.kind === "geo" && p.lon !== undefined && p.lat !== undefined ? Math.hypot((p.lon - summit.lon!) * Math.cos((summit.lat! * Math.PI) / 180), p.lat - summit.lat!) : Infinity;
  return doc.sites
    .filter((s) => s.kind === "station" && s.code && s.monitors.includes(volcano))
    .sort((a, b) => far(a.placement) - far(b.placement) || a.code!.localeCompare(b.code!))
    .map((s) => s.code!);
}

const streamsOf = async (read: Reader, volcano: string, keep: (s: StreamInfo) => boolean): Promise<StreamInfo[]> => {
  const [{ streams }, order] = await Promise.all([read("/api/fdsnws/v1/streams", z.object({ streams: z.array(streamSchema) })), stations(read, volcano)]);
  return streams.filter((s) => s.kind === "scalar" && order.includes(s.station) && keep(s)).sort((a, b) => order.indexOf(a.station) - order.indexOf(b.station) || a.sid.localeCompare(b.sid));
};
const DERIVED = new Set(["RS", "DR"]);
const isRsam = (s: StreamInfo) => s.location === "RS" && s.channel === "UXZ";
const isDr = (s: StreamInfo) => s.location === "DR" && s.channel === "UXS";
const UNITS: Record<string, string> = { COUNTS: "counts", CM2: "cm²", "M/S": "m/s", RATIO: "", V: "V", C: "°C", PCT: "%" };

/** The archive answers with the least and greatest value of each piece of time; their middle stands for the piece. */
const stream: Source["load"] = async (read, _v, sid, w, signal) => {
  const { streams } = await read("/api/fdsnws/v1/streams", z.object({ streams: z.array(streamSchema) }));
  const gain = streams.find((s) => s.sid === sid)?.gain || 1;
  const bins = ((w.to - w.from) / DAY) * (w.step === "hour" ? 24 : 1);
  const s = await fetchSeries({ sid, start: iso(w.from), end: iso(w.to), maxPoints: Math.min(20_000, Math.max(2_000, Math.round(bins * 48))) }, signal);
  if (!s) return raw([]);
  const c = toColumns(s);
  return { t: Array.from(c.t), v: Array.from(c.t, (_, i) => (c.min[i]! + c.max[i]!) / 2 / gain) };
};

const span = (w: Window) => ({ from: iso(w.from), to: iso(w.to) });
const tiltSeries = z.object({ t: list(z.string()), radial: numbers, tangential: numbers });
const dvvSeries = z.object({ t: list(z.string()), dvv: numbers, pairs: list(z.object({ pair: z.string(), t: list(z.string()), dvv: numbers })) });
const RATIOS = [["co2_so2", "CO₂/SO₂"], ["h2s_so2", "H₂S/SO₂"], ["h2o_so2", "H₂O/SO₂"]] as const;

export const SOURCES: Source[] = [
  { id: "quakes", group: "seismic", label: "src_quakes", unit: "", permission: "events.catalogues.get", bins: "sum", finest: "hour", style: "bars", targets: quakeTypes, load: quakes("counts") },
  { id: "energy", group: "seismic", label: "src_energy", unit: "J", permission: "events.catalogues.get", bins: "sum", finest: "hour", style: "bars", scale: "log", targets: quakeTypes, load: quakes("energy_j") },
  {
    id: "rsam", group: "seismic", label: "src_rsam", unit: "counts", permission: "fdsnws.streams.read", bins: "median", finest: "hour", style: "line",
    targets: async (read, v) => (await streamsOf(read, v, isRsam)).map((s) => ({ id: s.sid, label: s.station })), load: stream,
  },
  {
    id: "reduced_displacement", group: "seismic", label: "src_reduced_displacement", unit: "cm²", permission: "fdsnws.streams.read", bins: "median", finest: "hour", style: "line",
    targets: async (read, v) => (await streamsOf(read, v, isDr)).map((s) => ({ id: s.sid, label: s.station })), load: stream,
  },
  {
    id: "velocity_change", group: "seismic", label: "src_velocity_change", unit: "%", permission: "forecast.data.read", bins: "mean", finest: "day", style: "line",
    targets: async (read, volcano) => {
      const pairs = await orNone(read(`/api/forecast/v1/dvv/pairs?${qs({ volcano })}`, z.object({ pairs: list(z.object({ pair: z.string(), days: z.number() })) })), { pairs: [] });
      const known = pairs.pairs.filter((p) => p.days > 0);
      return known.length ? [{ id: "", label: "" }, ...known.map((p) => ({ id: p.pair, label: p.pair }))] : [];
    },
    load: async (read, volcano, pair, w) => {
      const s = await orNone(read(`/api/forecast/v1/dvv/series?${qs({ volcano, start: iso(w.from), end: iso(w.to) })}`, dvvSeries), { t: [], dvv: [], pairs: [] });
      const own = pair ? s.pairs.find((p) => p.pair === pair) : s;
      return raw((own?.t ?? []).map((t, i) => [at(t), own!.dvv[i]]));
    },
  },
  {
    id: "explosions", group: "seismic", label: "src_explosions", unit: "", permission: "infrasound.arrays.read", bins: "sum", finest: "hour", style: "bars",
    targets: async (read, volcano) => {
      const { arrays } = await read("/api/infrasound/v1/arrays", z.object({ arrays: list(z.object({ volcano: z.string() })) }));
      return arrays.some((a) => a.volcano === volcano) ? [{ id: "", label: "" }] : [];
    },
    load: async (read, volcano, _t, w) => {
      const found = await inPieces(w, 92, (a, b) => read(`/api/infrasound/v1/detections?${qs({ volcano, kind: "explosion", from: iso(a), to: iso(b), limit: 5000 })}`, z.object({ detections: list(z.object({ onset: z.string() })) })));
      // Every hour starts at none; the detections add to it.
      const zeros = Array.from({ length: Math.ceil((w.to - w.from) / 3600) }, (_, i) => [w.from + i * 3600, 0] as const);
      return raw([...zeros, ...found.flatMap((f) => f.detections.map((d) => [at(d.onset), 1] as const))]);
    },
  },
  {
    id: "tilt", group: "deformation", label: "src_tilt", unit: "µrad", permission: "deformation.solutions.read", bins: "mean", finest: "day", style: "line",
    targets: async (read, volcano) => {
      const [found, order] = await Promise.all([orNone(read(`${D}/tilt/stations?${qs({ volcano })}`, z.object({ stations: list(z.object({ station: z.string() })) })), { stations: [] }), stations(read, volcano)]);
      const place = (s: string) => (order.indexOf(s) + 1 || Infinity);
      const names = found.stations.map((s) => s.station).sort((a, b) => place(a) - place(b));
      return (["radial", "tangential"] as const).flatMap((axis) => names.map((s) => ({ id: `${s}:${axis}`, label: `${s} ${getLocale() === "id" ? { radial: "radial", tangential: "tangensial" }[axis] : axis}` })));
    },
    load: async (read, volcano, target, w) => {
      const [station, axis] = target.split(":") as [string, "radial" | "tangential"];
      const s = await read(`${D}/tilt/series?${qs({ volcano, station, ...span(w) })}`, tiltSeries);
      return raw(s.t.map((t, i) => [at(t), s[axis]?.[i]]));
    },
  },
  {
    id: "baseline", group: "deformation", label: "src_baseline", unit: "mm", permission: "deformation.solutions.read", bins: "mean", finest: "day", style: "line",
    targets: async (read, volcano) =>
      (await orNone(read(`${D}/baselines?${qs({ volcano })}`, z.object({ baselines: list(z.object({ id: z.string(), a: z.string(), b: z.string() })) })), { baselines: [] })).baselines.map((b) => ({ id: b.id, label: `${b.a}–${b.b}` })),
    load: async (read, volcano, id, w) => {
      const s = await read(`${D}/baselines/${encodeURIComponent(id)}/series?${qs({ volcano, ...span(w) })}`, z.object({ t: list(z.string()), dl: numbers }));
      return raw(s.t.map((t, i) => [at(t), s.dl[i]]));
    },
  },
  {
    id: "gnss", group: "deformation", label: "src_gnss", unit: "mm", permission: "deformation.solutions.read", bins: "mean", finest: "day", style: "line",
    targets: async (read, volcano) => {
      const { stations: all } = await orNone(read(`${D}/stations?${qs({ volcano })}`, z.object({ stations: list(z.object({ code: z.string(), role: z.string() })) })), { stations: [] });
      const words = getLocale() === "id" ? { u: "atas", e: "timur", n: "utara" } : { u: "up", e: "east", n: "north" };
      return (["u", "e", "n"] as const).flatMap((axis) => all.filter((s) => s.role !== "reference").map((s) => ({ id: `${s.code}:${axis}`, label: `${s.code} ${words[axis]}` })));
    },
    load: async (read, volcano, target, w) => {
      const [station, axis] = target.split(":") as [string, "u" | "e" | "n"];
      const s = await read(`${D}/solutions?${qs({ volcano, station, ...span(w) })}`, z.object({ t: list(z.string()), e: numbers, n: numbers, u: numbers }));
      return raw(s.t.map((t, i) => [at(t), s[axis][i]]));
    },
  },
  {
    id: "edm", group: "deformation", label: "src_edm", unit: "mm", permission: "deformation.solutions.read", bins: "mean", finest: "day", style: "dots",
    targets: async (read, volcano) => (await orNone(read(`${D}/edm/lines?${qs({ volcano })}`, z.object({ lines: list(z.object({ id: z.string(), title: z.string() })) })), { lines: [] })).lines.map((l) => ({ id: l.id, label: l.title || l.id })),
    load: async (read, volcano, id, w) => {
      const { measurements: m } = await read(`${D}/edm/lines/${encodeURIComponent(id)}/measurements?${qs({ volcano, ...span(w) })}`, z.object({ measurements: list(z.object({ measured_at: z.string(), distance_m: z.number() })) }));
      return raw(m.map((x) => [at(x.measured_at), (x.distance_m - m[0]!.distance_m) * 1000]));
    },
  },
  {
    id: "so2", group: "gas", label: "src_so2", unit: "t/d", permission: "gas.data.read", bins: "mean", finest: "day", style: "dots",
    targets: async (read, volcano) => ((await read(`/api/gas/v1/instruments?${qs({ volcano })}`, z.object({ instruments: list(z.object({ kind: z.string() })) }))).instruments.some((i) => i.kind !== "multigas") ? [{ id: "", label: "" }] : []),
    load: async (read, volcano, _t, w) => {
      const days = Math.min(366, Math.ceil((w.to - w.from) / DAY) + 1);
      const s = await read(`/api/gas/v1/flux/daily?${qs({ volcano, days, to: iso(w.to) })}`, z.object({ days: list(z.object({ day: z.string(), mean_t_d: z.number().nullish(), traverse_t_d: z.number().nullish() })) }));
      return raw(s.days.map((d) => [at(`${d.day}T12:00:00Z`), d.mean_t_d ?? d.traverse_t_d]));
    },
  },
  {
    id: "gas_ratio", group: "gas", label: "src_gas_ratio", unit: "", permission: "gas.data.read", bins: "median", finest: "hour", style: "dots",
    targets: async (read, volcano) =>
      (await read(`/api/gas/v1/instruments?${qs({ volcano })}`, z.object({ instruments: list(z.object({ kind: z.string() })) }))).instruments.some((i) => i.kind === "multigas") ? RATIOS.map(([id, label]) => ({ id, label })) : [],
    load: async (read, volcano, ratio, w) => {
      const reading = z.object({ at: z.string(), quality: z.string(), co2_so2: z.number().nullish(), h2s_so2: z.number().nullish(), h2o_so2: z.number().nullish() });
      const found = await inPieces(w, 92, (a, b) => read(`/api/gas/v1/multigas?${qs({ volcano, from: iso(a), to: iso(b), limit: 20_000 })}`, z.object({ readings: list(reading) })));
      return raw(found.flatMap((f) => f.readings.filter((r) => r.quality !== "poor").map((r) => [at(r.at), r[ratio as "co2_so2"]] as const)));
    },
  },
  {
    id: "thermal", group: "thermal", label: "src_thermal", unit: "°C", permission: "thermal.data.read", bins: "max", finest: "hour", style: "line",
    targets: async (read, volcano) => {
      const { cameras } = await read(`/api/thermal/v1/cameras?${qs({ volcano })}`, z.object({ cameras: list(z.object({ sid: z.string(), label: z.string(), station: z.string(), rois: list(z.object({ id: z.string(), label: z.string() })) })) }));
      return cameras.flatMap((c) => c.rois.map((r) => ({ id: `${c.sid}|${r.id}`, label: `${c.label || c.station}, ${r.label || r.id}` })));
    },
    load: async (read, _v, target, w) => {
      const [sid, roi] = target.split("|") as [string, string];
      const s = await read(`/api/thermal/v1/cameras/${encodeURIComponent(sid)}/series?${qs({ ...span(w), roi })}`, z.object({ series: list(z.object({ roi: z.string(), samples: list(z.object({ at: z.string(), max_c: z.number() })) })) }));
      return raw((s.series.find((x) => x.roi === roi)?.samples ?? []).map((x) => [at(x.at), x.max_c]));
    },
  },
  {
    id: "radiative_power", group: "thermal", label: "src_radiative_power", unit: "MW", permission: "thermal.data.read", bins: "max", finest: "hour", style: "bars",
    targets: async () => [{ id: "", label: "" }],
    load: async (read, volcano, _t, w) => {
      const s = await read(`/api/thermal/v1/hotspots/vrp?${qs({ volcano, ...span(w) })}`, z.object({ overpasses: list(z.object({ at: z.string(), vrp_mw: z.number().nullish() })) }));
      return raw(s.overpasses.map((o) => [at(o.at), o.vrp_mw]));
    },
  },
  {
    id: "rain", group: "weather", label: "src_rain", unit: "mm", permission: "lahar.status.read", bins: "sum", finest: "hour", style: "bars",
    targets: async (read, volcano) => (await read(`/api/lahar/v1/rivers?${qs({ volcano })}`, z.object({ rivers: list(z.object({ id: z.string(), display_name: z.string() })) }))).rivers.map((r) => ({ id: r.id, label: r.display_name })),
    load: async (read, _v, river, w) => {
      const hour = (t: number) => Math.floor(t / 3600) * 3600;
      const found = await inPieces({ ...w, from: hour(w.from) }, 31, (a, b) => read(`/api/lahar/v1/rain/series?${qs({ river, from: iso(a), to: iso(b), step: 3600 })}`, z.object({ from: z.string(), step_s: z.number(), values: numbers })));
      return raw(found.flatMap((f) => f.values.map((v, i) => [at(f.from) + i * f.step_s, v] as const)));
    },
  },
  {
    id: "scalar", group: "other", label: "src_scalar", unit: "", permission: "fdsnws.streams.read", bins: "mean", finest: "hour", style: "line",
    targets: async (read, v) =>
      (await streamsOf(read, v, (s) => !DERIVED.has(s.location) || !(isRsam(s) || isDr(s)))).map((s) => ({
        id: s.sid,
        label: `${s.station} ${s.sensor || `${s.location} ${s.channel}`.trim()}${s.sensor ? ` (${`${s.location} ${s.channel}`.trim()})` : ""}`,
        unit: s.gain_unit ? (UNITS[s.gain_unit] ?? s.gain_unit) : "",
      })),
    load: stream,
  },
];

export const sourceOf = (id: string): Source | undefined => SOURCES.find((s) => s.id === id);

/** A value for reading: whole counts, three figures otherwise, powers of ten for energies. */
export function valueText(v: number, unit: string): string {
  if (Number.isNaN(v)) return "–";
  const big = Math.abs(v) >= 1e6;
  const n = formatNumber(v, big ? { notation: "scientific", maximumFractionDigits: 1 } : Number.isInteger(v) ? {} : { maximumSignificantDigits: 3 });
  return unit ? `${n} ${unit}` : n;
}
