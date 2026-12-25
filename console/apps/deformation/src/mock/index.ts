import { MockApi, MockError, registerMockApi, reply } from "@openkaldera/sdk";
import { DEFORMATION_API } from "../api/client";
import { EVENT_KINDS, type EventKind } from "../api/schemas";
import { mockActor } from "./actor";
import {
  allEvents, baselineSeries, baselines, checkReference, edmLines, edmMeasurements, materialise, parseRemove, parseWindow, runModel, solutions,
  stationStates, summary, tilt, tiltStations, velocities,
} from "./compute";
import { EDM_LINES, GNSS, VOLCANO } from "./network";
import { MS_PER_DAY } from "./science/fit";
import { deformationStore, type StoredEvent, type StoredMeasurement } from "./state";

const iso = (t: number) => new Date(t).toISOString();
const obj = (b: unknown): Record<string, unknown> => (b && typeof b === "object" && !Array.isArray(b) ? (b as Record<string, unknown>) : {});
const modelName = (id: string) => `//deformation.openkaldera.org/models/${id}`;

/** The first time models are asked for, the sample holds one run over the last 90 days, chosen as preferred. */
function ensureModels(now: number) {
  if (deformationStore.get().modelsSeeded) return;
  const run = runModel({ title: "Summit source, last 90 days", notes: "Reference run for the weekly report.", reference: "REF1", from: iso(now - 90 * MS_PER_DAY), to: iso(now) }, now, "analyst@kaldera.local");
  deformationStore.update((s) => ({ ...s, modelsSeeded: true, models: [{ ...run, id: "mdl-weekly", preferred: true, created_at: iso(now - 2 * MS_PER_DAY) }, ...s.models] }));
}

function validEventPatch(b: Record<string, unknown>, partial: boolean, now: number): Partial<StoredEvent> {
  const out: Partial<StoredEvent> = {};
  if (b.kind !== undefined || !partial) {
    if (!EVENT_KINDS.includes(b.kind as EventKind)) throw new MockError(400, `kind must be one of ${EVENT_KINDS.join(", ")}`);
    out.kind = b.kind as EventKind;
  }
  if (b.at !== undefined || !partial) {
    const t = typeof b.at === "string" ? Date.parse(b.at) : NaN;
    if (!Number.isFinite(t)) throw new MockError(400, "at must be an RFC 3339 time");
    if (t > now + 3_600_000) throw new MockError(400, "at cannot be in the future");
    out.at = iso(t);
  }
  if (b.title !== undefined || !partial) {
    const title = typeof b.title === "string" ? b.title.trim() : "";
    if (!title || title.length > 120) throw new MockError(400, "title is required, at most 120 characters");
    out.title = title;
  }
  if (b.notes !== undefined) {
    if (typeof b.notes !== "string" || b.notes.length > 2000) throw new MockError(400, "notes must be text, at most 2000 characters");
    out.notes = b.notes;
  }
  if (b.stations !== undefined) {
    if (!Array.isArray(b.stations) || b.stations.some((s) => typeof s !== "string")) throw new MockError(400, "stations must be a list of station codes");
    const unknown = (b.stations as string[]).filter((s) => !GNSS.some((g) => g.code === s));
    if (unknown.length) throw new MockError(400, `unknown stations: ${unknown.join(", ")}`);
    out.stations = [...new Set(b.stations as string[])];
  }
  if (b.step !== undefined) {
    if (typeof b.step !== "boolean") throw new MockError(400, "step must be true or false");
    out.step = b.step;
  }
  return out;
}

/** Two offsets on one day at the same station cannot be told apart by a daily fit. */
function checkStepClash(e: StoredEvent, now: number) {
  if (!e.step) return;
  const me = materialise(e, now);
  const day = me.at.slice(0, 10);
  const clash = allEvents(now).find((o) => o.id !== e.id && o.step && o.at.slice(0, 10) === day && (o.stations.length === 0 || me.stations.length === 0 || o.stations.some((s) => me.stations.includes(s))));
  if (clash) throw new MockError(409, `"${clash.title}" already places an offset on ${day} at the same station`);
}

export function deformationMockApi(opts: { latencyMs?: number; now?: () => number } = {}): MockApi {
  const api = new MockApi(DEFORMATION_API, opts);
  const now = opts.now ?? (() => Date.now());

  api.get("/stations", () => {
    const n = now();
    return {
      volcano: VOLCANO,
      volcanoes: [VOLCANO.id],
      stations: stationStates(n).map(({ g, first, last, state }) => ({
        name: `//deformation.openkaldera.org/stations/${g.code}`,
        code: g.code,
        role: g.role,
        lon: g.lon,
        lat: g.lat,
        height_m: g.height,
        receiver: g.receiver,
        antenna: g.antenna,
        first_epoch: first ? iso(first) : iso(n),
        last_epoch: last ? iso(last) : null,
        state,
      })),
    };
  });

  api.get("/solutions", ({ query }) => {
    const station = query.get("station");
    if (!station) throw new MockError(400, "station is required");
    const n = now();
    return solutions(station, checkReference(query.get("reference")), parseWindow(query, n), n, parseRemove(query));
  });

  api.get("/velocities", ({ query }) => {
    const n = now();
    const seasonal = query.get("seasonal") === "true";
    const w = parseWindow(query, n);
    if (w.to - w.from < 30 * MS_PER_DAY) throw new MockError(400, "a velocity needs a window of at least 30 days");
    return velocities(checkReference(query.get("reference")), w, seasonal, n);
  });

  api.get("/baselines", ({ query }) => {
    const n = now();
    const w = parseWindow(query, n);
    return { from: iso(w.from), to: iso(w.to), baselines: baselines(w, n) };
  });
  api.get("/baselines/{id}/series", ({ params, query }) => {
    const n = now();
    return baselineSeries(params.id!, parseWindow(query, n), n);
  });

  api.get("/tilt/stations", () => ({ stations: tiltStations() }));
  api.get("/tilt/series", ({ query }) => {
    const station = query.get("station");
    if (!station) throw new MockError(400, "station is required");
    const n = now();
    return tilt(station, parseWindow(query, n), n);
  });

  api.get("/edm/lines", ({ query }) => {
    const n = now();
    const w = parseWindow(query, n);
    return { from: iso(w.from), to: iso(w.to), lines: edmLines(w, n) };
  });
  api.get("/edm/lines/{id}/measurements", ({ params, query }) => {
    const n = now();
    return { line_id: params.id!, measurements: edmMeasurements(params.id!, n, parseWindow(query, n)) };
  });
  api.post("/edm/lines/{id}/measurements", ({ params, body }) => {
    const n = now();
    const line = EDM_LINES.find((l) => l.id === params.id);
    if (!line) throw new MockError(404, `no EDM line ${params.id}`);
    const b = obj(body);
    const t = typeof b.measured_at === "string" ? Date.parse(b.measured_at) : NaN;
    if (!Number.isFinite(t)) throw new MockError(400, "measured_at must be an RFC 3339 time");
    if (t > n + 3_600_000) throw new MockError(400, "measured_at cannot be in the future");
    if (typeof b.distance_m !== "number" || !(b.distance_m > 0)) throw new MockError(400, "distance_m must be a positive number of metres");
    const existing = edmMeasurements(line.id, n);
    const latest = existing[existing.length - 1];
    if (latest && Math.abs(b.distance_m - latest.distance_m) > 0.5) throw new MockError(422, `distance differs from the line's last length (${latest.distance_m.toFixed(3)} m) by more than 0.5 m: check the reading or the line`);
    const sigma = b.sigma_mm === undefined ? 3 : b.sigma_mm;
    if (typeof sigma !== "number" || sigma < 0.1 || sigma > 50) throw new MockError(400, "sigma_mm must lie within 0.1–50");
    const optNum = (v: unknown, k: string, lo: number, hi: number) => {
      if (v === undefined || v === null || v === "") return null;
      if (typeof v !== "number" || v < lo || v > hi) throw new MockError(400, `${k} must lie within ${lo}–${hi}`);
      return v;
    };
    const minute = iso(t).slice(0, 16);
    if (existing.some((m) => m.measured_at.slice(0, 16) === minute)) throw new MockError(409, "the line already has a measurement at that minute");
    const m: StoredMeasurement = {
      id: `edm-${Math.random().toString(36).slice(2, 9)}`,
      line_id: line.id,
      measured_at: iso(t),
      distance_m: b.distance_m,
      sigma_mm: sigma,
      temperature_c: optNum(b.temperature_c, "temperature_c", -20, 50),
      pressure_hpa: optNum(b.pressure_hpa, "pressure_hpa", 500, 1100),
      campaign: typeof b.campaign === "string" && b.campaign.trim() ? b.campaign.trim().slice(0, 40) : iso(t).slice(0, 7),
      notes: typeof b.notes === "string" ? b.notes.slice(0, 2000) : "",
      recorded_by: mockActor(),
      source: "manual",
    };
    deformationStore.update((s) => ({ ...s, measurements: [...s.measurements, m] }));
    return reply(201, { ...m, name: `//deformation.openkaldera.org/edmLines/${line.id}/measurements/${m.id}` });
  });
  api.delete("/edm/lines/{id}/measurements/{measurement}", ({ params }) => {
    const n = now();
    const all = edmMeasurements(params.id!, n);
    const m = all.find((x) => x.id === params.measurement);
    if (!m) throw new MockError(404, "no such measurement");
    deformationStore.update((s) => (s.measurements.some((x) => x.id === m.id) ? { ...s, measurements: s.measurements.filter((x) => x.id !== m.id) } : { ...s, deleted: [...s.deleted, m.id] }));
    return reply(204);
  });

  api.get("/events", ({ query }) => {
    const n = now();
    let list = allEvents(n);
    if (query.get("from") || query.get("to")) {
      const w = parseWindow(query, n);
      list = list.filter((e) => Date.parse(e.at) >= w.from && Date.parse(e.at) <= w.to);
    }
    const station = query.get("station");
    if (station) list = list.filter((e) => e.stations.length === 0 || e.stations.includes(station));
    return { events: list };
  });
  api.post("/events", ({ body }) => {
    const n = now();
    const v = validEventPatch(obj(body), false, n);
    const e: StoredEvent = { id: `ev-${Math.random().toString(36).slice(2, 9)}`, kind: v.kind!, at: v.at!, title: v.title!, notes: v.notes ?? "", stations: v.stations ?? [], step: v.step ?? false, created_by: mockActor(), created_at: iso(n), updated_at: iso(n) };
    checkStepClash(e, n);
    deformationStore.update((s) => ({ ...s, events: [...s.events, e] }));
    return reply(201, materialise(e, n));
  });
  api.patch("/events/{id}", ({ params, body }) => {
    const n = now();
    const cur = deformationStore.get().events.find((e) => e.id === params.id);
    if (!cur) throw new MockError(404, "no such event");
    const v = validEventPatch(obj(body), true, n);
    const next: StoredEvent = { ...cur, ...v, updated_at: iso(n) };
    if (v.at) {
      delete next.offset_days;
      delete next.offset_hours;
    }
    checkStepClash(next, n);
    deformationStore.update((s) => ({ ...s, events: s.events.map((e) => (e.id === cur.id ? next : e)) }));
    return materialise(next, n);
  });
  api.delete("/events/{id}", ({ params }) => {
    if (!deformationStore.get().events.some((e) => e.id === params.id)) throw new MockError(404, "no such event");
    deformationStore.update((s) => ({ ...s, events: s.events.filter((e) => e.id !== params.id) }));
    return reply(204);
  });

  api.get("/models", () => {
    ensureModels(now());
    return { models: [...deformationStore.get().models].sort((a, b) => b.created_at.localeCompare(a.created_at)).map((m) => ({ ...m, name: modelName(m.id) })) };
  });
  api.get("/models/{id}", ({ params }) => {
    ensureModels(now());
    const m = deformationStore.get().models.find((x) => x.id === params.id);
    if (!m) throw new MockError(404, "no such model run");
    return { ...m, name: modelName(m.id) };
  });
  api.post("/models", ({ body }) => {
    const n = now();
    ensureModels(n);
    const m = runModel(obj(body), n, mockActor());
    deformationStore.update((s) => ({ ...s, models: [m, ...s.models] }));
    return reply(201, { ...m, name: modelName(m.id) });
  });
  api.patch("/models/{id}", ({ params, body }) => {
    const b = obj(body);
    const cur = deformationStore.get().models.find((x) => x.id === params.id);
    if (!cur) throw new MockError(404, "no such model run");
    const next = { ...cur };
    if (b.title !== undefined) {
      if (typeof b.title !== "string" || !b.title.trim() || b.title.length > 120) throw new MockError(400, "title is required, at most 120 characters");
      next.title = b.title.trim();
    }
    if (b.notes !== undefined) {
      if (typeof b.notes !== "string" || b.notes.length > 2000) throw new MockError(400, "notes must be text, at most 2000 characters");
      next.notes = b.notes;
    }
    deformationStore.update((s) => ({ ...s, models: s.models.map((m) => (m.id === cur.id ? next : m)) }));
    return { ...next, name: modelName(next.id) };
  });
  api.delete("/models/{id}", ({ params }) => {
    const cur = deformationStore.get().models.find((x) => x.id === params.id);
    if (!cur) throw new MockError(404, "no such model run");
    if (cur.preferred) throw new MockError(409, "the preferred model cannot be deleted: prefer another run first");
    deformationStore.update((s) => ({ ...s, models: s.models.filter((m) => m.id !== cur.id) }));
    return reply(204);
  });
  api.post("/models/{id}/prefer", ({ params }) => {
    const cur = deformationStore.get().models.find((x) => x.id === params.id);
    if (!cur) throw new MockError(404, "no such model run");
    deformationStore.update((s) => ({ ...s, models: s.models.map((m) => ({ ...m, preferred: m.id === cur.id })) }));
    return { ...cur, preferred: true, name: modelName(cur.id) };
  });

  api.get("/summary", ({ query }) => {
    const n = now();
    ensureModels(n);
    const w = parseWindow(query, n);
    if (w.to - w.from < 30 * MS_PER_DAY) throw new MockError(400, "the summary needs a window of at least 30 days");
    return summary(w, checkReference(query.get("reference") ?? "REF1"), n);
  });

  return api;
}

registerMockApi(deformationMockApi());

export const resetDeformationMock = () => deformationStore.reset();
