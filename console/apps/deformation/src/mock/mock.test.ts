import { beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { baselinesResponse, edmLinesResponse, edmMeasurementSchema, eventSchema, eventsResponse, modelSchema, modelsResponse, solutionsSchema, stationsResponse, summarySchema, tiltSeriesSchema, velocitiesResponse } from "../api/schemas";
import { deformationMockApi, resetDeformationMock } from "./index";
import { MS_PER_DAY } from "./science/fit";

const NOW = Date.parse("2026-12-01T10:00:00Z");
const api = deformationMockApi({ latencyMs: 0, now: () => NOW });
const P = "/api/deformation/v1";
const iso = (t: number) => new Date(t).toISOString();
const last = (days: number) => `from=${iso(NOW - days * MS_PER_DAY)}&to=${iso(NOW)}`;

async function call<T>(path: string, schema: z.ZodType<T>, init: RequestInit = {}): Promise<{ status: number; body: T }> {
  const r = await api.handle(P + path, init);
  const text = await r.text();
  const body = text ? JSON.parse(text) : undefined;
  if (r.ok && r.status !== 204) return { status: r.status, body: schema.parse(body) };
  return { status: r.status, body };
}
const post = (body: unknown, method = "POST"): RequestInit => ({ method, body: JSON.stringify(body) });

beforeEach(() => resetDeformationMock());

describe("deformation mock service", () => {
  it("lists the GNSS network with a reference station and freshness", async () => {
    const { body } = await call("/stations", stationsResponse);
    expect(body.stations.map((s) => s.code)).toContain("REF1");
    expect(body.stations.find((s) => s.code === "ST06")!.state).toBe("late");
    expect(body.stations.find((s) => s.code === "ST01")!.state).toBe("reporting");
  });

  it("serves daily positions with provenance, zeroed at the start of the window, and removes the trend on request", async () => {
    const raw = await call(`/solutions?station=ST01&reference=REF1&${last(90)}`, solutionsSchema);
    expect(raw.body.t.length).toBeGreaterThan(80);
    expect(raw.body.processing.reference_frame).toBe("IGS20");
    expect(Math.abs(raw.body.u[0]!)).toBeLessThan(0.01);
    // Uplift over 90 days of inflation: tens of millimetres.
    expect(raw.body.fitted_u[raw.body.fitted_u.length - 1]!).toBeGreaterThan(10);
    const flat = await call(`/solutions?station=ST01&reference=REF1&remove=trend&${last(90)}`, solutionsSchema);
    // What remains is the acceleration a straight line cannot take out.
    expect(Math.abs(flat.body.fitted_u[flat.body.fitted_u.length - 1]!)).toBeLessThan(raw.body.fitted_u[raw.body.fitted_u.length - 1]! / 2);
    expect((await call(`/solutions?station=ST01&remove=bogus`, z.unknown())).status).toBe(400);
    expect((await call(`/solutions?station=XX99`, z.unknown())).status).toBe(404);
  });

  it("finds outward and upward motion decaying with distance from the summit", async () => {
    const { body } = await call(`/velocities?reference=REF1&${last(90)}`, velocitiesResponse);
    const v = (c: string) => body.velocities.find((x) => x.station === c)!;
    expect(v("ST01").vu).toBeGreaterThan(40);
    expect(v("ST01").vu).toBeGreaterThan(v("ST05").vu);
    expect(v("ST01").ve).toBeLessThan(0); // west of the source: moves west
    expect(v("ST02").vn).toBeGreaterThan(0); // north of it: moves north
    expect(body.skipped).toContainEqual({ station: "REF1", reason: "reference_station" });
    // In the global frame the plate's eastward motion dominates the far station.
    const g = await call(`/velocities?reference=IGS20&${last(365)}`, velocitiesResponse);
    expect(g.body.velocities.find((x) => x.station === "REF1")!.ve).toBeGreaterThan(15);
    expect((await call(`/velocities?${`from=${iso(NOW - 10 * MS_PER_DAY)}&to=${iso(NOW)}`}`, z.unknown())).status).toBe(400);
  });

  it("estimates the antenna-change offset where an event asks for one", async () => {
    // Before the inflation began, where a straight line describes the motion.
    const { body } = await call(`/velocities?reference=REF1&from=${iso(NOW - 300 * MS_PER_DAY)}&to=${iso(NOW - 145 * MS_PER_DAY)}`, velocitiesResponse);
    const st = body.velocities.find((x) => x.station === "ST03")!.steps.find((s) => s.event_id === "ev-antenna-st03")!;
    expect(st.u).toBeGreaterThan(6);
    expect(st.u).toBeLessThan(20);
  });

  it("calls the volcano inflating now and stable before the episode", async () => {
    const now = await call(`/summary?${last(90)}`, summarySchema);
    expect(now.body.state).toBe("inflating");
    expect(now.body.uplift!.station).toBe("ST01");
    expect(now.body.stations.late).toBe(1);
    expect(now.body.changes.some((c) => c.kind === "station_late" && c.station === "ST06")).toBe(true);
    const before = await call(`/summary?from=${iso(NOW - 400 * MS_PER_DAY)}&to=${iso(NOW - 250 * MS_PER_DAY)}`, summarySchema);
    expect(before.body.state).toBe("stable");
  });

  it("extends baselines across the summit and shortens EDM lines", async () => {
    const { body } = await call(`/baselines?${last(90)}`, baselinesResponse);
    expect(body.baselines.find((b) => b.id === "ST01-ST02")!.rate).toBeGreaterThan(10);
    // One line's trend is close to its measurement noise; the mean of all lines over 200 days is well clear of it.
    const { lines } = (await call(`/edm/lines?${last(200)}`, edmLinesResponse)).body;
    const rates = lines.map((l) => l.rate_mm_per_day!);
    expect(rates.reduce((sum, r) => sum + r, 0) / rates.length).toBeLessThan(0);
  });

  it("serves tilt with radial tilt growing during inflation", async () => {
    const { body } = await call(`/tilt/series?station=ST01&${last(90)}`, tiltSeriesSchema);
    expect(body.radial_rate).toBeGreaterThan(0);
    expect((await call(`/tilt/series?station=ST05&${last(90)}`, z.unknown())).status).toBe(404);
  });

  it("validates, refuses clashing offsets, edits and deletes events", async () => {
    expect((await call("/events", z.unknown(), post({ kind: "antenna_change", at: iso(NOW), title: "" }))).status).toBe(400);
    expect((await call("/events", z.unknown(), post({ kind: "volcano", at: iso(NOW), title: "x" }))).status).toBe(400);
    expect((await call("/events", z.unknown(), post({ kind: "other", at: iso(NOW + 5 * MS_PER_DAY), title: "x" }))).status).toBe(400);
    const made = await call("/events", eventSchema, post({ kind: "antenna_change", at: iso(NOW - 3 * MS_PER_DAY), title: "New antenna", stations: ["ST02"], step: true }));
    expect(made.status).toBe(201);
    const clash = await call("/events", z.unknown(), post({ kind: "receiver_change", at: iso(NOW - 3 * MS_PER_DAY + 3_600_000), title: "Receiver", stations: [], step: true }));
    expect(clash.status).toBe(409);
    const patched = await call(`/events/${made.body.id}`, eventSchema, post({ title: "Antenna CR-3" }, "PATCH"));
    expect(patched.body.title).toBe("Antenna CR-3");
    expect((await call(`/events/${made.body.id}`, z.unknown(), { method: "DELETE" })).status).toBe(204);
    const list = await call("/events", eventsResponse);
    expect(list.body.events.some((e) => e.id === made.body.id)).toBe(false);
  });

  it("records EDM measurements with a gross-error check and deletes them", async () => {
    const lines = await call(`/edm/lines?${last(90)}`, edmLinesResponse);
    const line = lines.body.lines[0]!;
    const far = await call(`/edm/lines/${line.id}/measurements`, z.unknown(), post({ measured_at: iso(NOW - 3_600_000), distance_m: line.length_m + 2 }));
    expect(far.status).toBe(422);
    const ok = await call(`/edm/lines/${line.id}/measurements`, edmMeasurementSchema, post({ measured_at: iso(NOW - 3_600_000), distance_m: line.length_m - 0.004, sigma_mm: 4 }));
    expect(ok.status).toBe(201);
    expect((await call(`/edm/lines/${line.id}/measurements`, z.unknown(), post({ measured_at: iso(NOW - 3_600_000), distance_m: line.length_m }))).status).toBe(409);
    expect((await call(`/edm/lines/${line.id}/measurements/${ok.body.id}`, z.unknown(), { method: "DELETE" })).status).toBe(204);
  });

  it("fits a Mogi source close to the true one, keeps one preferred run and protects it", async () => {
    const list = await call("/models", modelsResponse);
    const pref = list.body.models.find((m) => m.preferred)!;
    expect(pref.source.depth_km).toBeGreaterThan(1.5);
    expect(pref.source.depth_km).toBeLessThan(4);
    expect(Math.hypot(pref.source.east_km - 0.25, pref.source.north_km + 0.3)).toBeLessThan(1);
    expect(pref.source.dv_m3_per_yr).toBeGreaterThan(2e6);
    expect(pref.fit.variance_reduction).toBeGreaterThan(0.8);
    const run = await call("/models", modelSchema, post({ from: iso(NOW - 120 * MS_PER_DAY), to: iso(NOW), reference: "REF1", stations: ["ST01", "ST02", "ST03", "ST04", "ST05"], depth_min_km: 0.5, depth_max_km: 8 }));
    expect(run.status).toBe(201);
    expect((await call("/models", z.unknown(), post({ from: iso(NOW - 120 * MS_PER_DAY), to: iso(NOW), stations: ["ST01", "ST02"] }))).status).toBe(422);
    expect((await call(`/models/${pref.id}`, z.unknown(), { method: "DELETE" })).status).toBe(409);
    await call(`/models/${run.body.id}/prefer`, modelSchema, { method: "POST" });
    const after = await call("/models", modelsResponse);
    expect(after.body.models.filter((m) => m.preferred).map((m) => m.id)).toEqual([run.body.id]);
    expect((await call(`/models/${pref.id}`, z.unknown(), { method: "DELETE" })).status).toBe(204);
  });
});
