import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { changesResponseSchema, forecastsResponseSchema, graphSchema, impactSchema, predictionSchema, predictionsResponseSchema, scenarioSchema, scenariosResponseSchema, snapshotSchema, summarySchema, timelineSchema } from "../api/schemas";
import { resetTwinMock, twinMockApi } from "./index";

const api = twinMockApi({ latencyMs: 0 });
const P = "/api/twin/v1";
const DAY = 86_400_000;
const iso = (t: number) => new Date(t).toISOString();

async function call<T>(path: string, schema: z.ZodType<T>, init: RequestInit = {}): Promise<{ status: number; body: T }> {
  const r = await api.handle(P + path, init);
  const text = await r.text();
  const body = text ? JSON.parse(text) : undefined;
  if (r.ok && r.status !== 204) return { status: r.status, body: schema.parse(body) };
  return { status: r.status, body };
}
const send = (body: unknown, method = "POST"): RequestInit => ({ method, body: JSON.stringify(body) });

beforeEach(() => {
  // No platform service answers, so the twin is built on its own small network.
  vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 404 })));
  resetTwinMock();
});
afterEach(() => vi.unstubAllGlobals());

describe("twin mock service", () => {
  it("serves the dependency graph with stations, posts, links, power, gateways and the platform", async () => {
    const { body } = await call("/graph", graphSchema);
    const kinds = new Set(body.nodes.map((n) => n.kind));
    for (const k of ["station", "post", "office", "link", "power", "gateway", "platform"] as const) expect(kinds.has(k)).toBe(true);
    expect(body.nodes.filter((n) => n.kind === "station")).toHaveLength(6);
    const st04 = body.edges.filter((e) => e.from === "ST04");
    expect(st04.map((e) => e.role)).toEqual(expect.arrayContaining(["power", "telemetry", "gateway"]));
    // The two gateways carry the same streams: alternatives in one group.
    const gw = st04.filter((e) => e.role === "gateway");
    expect(gw).toHaveLength(2);
    expect(new Set(gw.map((e) => e.group)).size).toBe(1);
  });

  it("reconstructs a past snapshot with the outage the history recorded", async () => {
    const now = Date.now();
    const live = await call("/snapshot", snapshotSchema);
    expect(live.body.live).toBe(true);
    expect(live.body.nodes.find((n) => n.id === "ST04")!.condition).toBe("ok");
    const tl = await call(`/timeline?from=${iso(now - 7 * DAY)}&to=${iso(now)}`, timelineSchema);
    expect(tl.body.step_s).toBe(3600);
    const row = tl.body.nodes["ST04"]!;
    expect(row.length).toBe(tl.body.times.length);
    // The flaky radio link took ST04 down two days ago.
    const i = row.indexOf("x");
    expect(i).toBeGreaterThan(0);
    const at = Date.parse(tl.body.times[i]!) + 1800_000;
    const past = await call(`/snapshot?at=${iso(at)}`, snapshotSchema);
    expect(past.body.live).toBe(false);
    const st04 = past.body.nodes.find((n) => n.id === "ST04")!;
    expect(st04.condition).toBe("down");
    expect(st04.reasons.some((r) => r.startsWith("upstream:"))).toBe(true);
  });

  it("rejects times it cannot answer", async () => {
    const now = Date.now();
    expect((await call("/snapshot?at=yesterday", z.unknown())).status).toBe(400);
    expect((await call(`/snapshot?at=${iso(now + 3 * DAY)}`, z.unknown())).status).toBe(422);
    expect((await call(`/snapshot?at=${iso(now - 90 * DAY)}`, z.unknown())).status).toBe(422);
    expect((await call(`/timeline?from=${iso(now)}&to=${iso(now - DAY)}`, z.unknown())).status).toBe(400);
    expect((await call(`/timeline?step_s=600`, z.unknown())).status).toBe(400);
    expect((await call(`/changes?node=nowhere`, z.unknown())).status).toBe(404);
  });

  it("lists changes between two times, newest first, from the twin and the device history", async () => {
    const now = Date.now();
    const { body } = await call(`/changes?from=${iso(now - 30 * DAY)}&to=${iso(now)}`, changesResponseSchema);
    expect(body.changes.length).toBeGreaterThan(5);
    const times = body.changes.map((c) => c.at);
    expect([...times].sort().reverse()).toEqual(times);
    expect(new Set(body.changes.map((c) => c.source))).toContain("twin");
    // A node's changes include those of what it directly needs: its power, its link, its gateways.
    const graph = (await call("/graph", graphSchema)).body;
    const near = new Set(["ST04", ...graph.edges.filter((e) => e.from === "ST04").map((e) => e.to)]);
    const forNode = await call(`/changes?node=ST04&from=${iso(now - 30 * DAY)}&to=${iso(now)}`, changesResponseSchema);
    expect(forNode.body.changes.length).toBeGreaterThan(0);
    expect(forNode.body.changes.every((c) => near.has(c.node_id) || c.station === "ST04")).toBe(true);
  });

  it("summarises the network now", async () => {
    const { body } = await call("/summary", summarySchema);
    expect(body.stations.total).toBe(6);
    expect(body.gateways.total).toBe(2);
    expect(body.open_predictions).toBeGreaterThan(0);
  });

  it("works out what a post failure takes down, and what losing a gateway only degrades", async () => {
    const graph = (await call("/graph", graphSchema)).body;
    const post = graph.nodes.find((n) => n.kind === "post" && graph.edges.filter((e) => e.to === n.id && e.role === "relay").length > 0)!;
    const { body } = await call("/impact", impactSchema, send({ failed: [post.id] }));
    expect(body.stations_lost.length).toBeGreaterThan(0);
    expect(body.channels_lost.length).toBe(body.summary.channels_lost);
    expect(body.summary.locatable_km2_after).toBeLessThanOrEqual(body.summary.locatable_km2_before);
    expect(body.coverage.after.length).toBe(body.coverage.grid.cols * body.coverage.grid.rows);

    const gw = graph.nodes.find((n) => n.kind === "gateway")!;
    const one = await call("/impact", impactSchema, send({ failed: [gw.id] }));
    expect(one.body.stations_lost).toEqual([]);
    expect(one.body.stations_degraded).toHaveLength(6);
    const both = await call("/impact", impactSchema, send({ failed: graph.nodes.filter((n) => n.kind === "gateway").map((n) => n.id) }));
    expect(both.body.stations_lost).toHaveLength(6);
  });

  it("validates the failure list", async () => {
    expect((await call("/impact", z.unknown(), send({ failed: [] }))).status).toBe(400);
    expect((await call("/impact", z.unknown(), send({ failed: ["nowhere"] }))).status).toBe(422);
    expect((await call("/impact", z.unknown(), send({ failed: ["platform"] }))).status).toBe(422);
    expect((await call("/impact", z.unknown(), send({ failed: Array.from({ length: 21 }, (_, i) => `n${i}`) }))).status).toBe(400);
  });

  it("saves, renames, lists and deletes scenarios", async () => {
    expect((await call("/scenarios", z.unknown(), send({ failed: ["ST01"] }))).status).toBe(400);
    const created = await call("/scenarios", scenarioSchema, send({ title: " Post north loses power ", failed: ["power:site-post-north"] }));
    expect(created.status).toBe(201);
    expect(created.body.title).toBe("Post north loses power");
    expect(created.body.name).toContain("scenarios/");
    expect(created.body.summary.stations_lost).toBeGreaterThan(0);
    const renamed = await call(`/scenarios/${created.body.id}`, scenarioSchema, send({ title: "North blackout" }, "PATCH"));
    expect(renamed.body.title).toBe("North blackout");
    expect(renamed.body.failed).toEqual(["power:site-post-north"]);
    expect((await call("/scenarios", scenariosResponseSchema)).body.scenarios).toHaveLength(1);
    expect((await call(`/scenarios/${created.body.id}`, z.unknown(), { method: "DELETE" })).status).toBe(204);
    expect((await call(`/scenarios/${created.body.id}`, z.unknown())).status).toBe(404);
  });

  it("forecasts the wearing conditions and predicts the work, with confidence and a date to act by", async () => {
    const fc = (await call("/forecasts", forecastsResponseSchema)).body.forecasts;
    expect(new Set(fc.map((f) => f.metric))).toEqual(new Set(["battery_v", "mass_position", "loss_pct"]));
    const forSt04 = (await call("/forecasts?station=ST04", forecastsResponseSchema)).body.forecasts;
    expect(forSt04.some((f) => f.metric === "loss_pct" && f.node_id !== "ST04")).toBe(true);

    const preds = (await call("/predictions", predictionsResponseSchema)).body.predictions;
    expect(preds.length).toBeGreaterThan(0);
    for (const p of preds) {
      expect(p.confidence).toBeGreaterThanOrEqual(0.25);
      expect(Date.parse(p.due)).toBeLessThan(Date.parse(p.crosses_at));
      expect(p.name).toContain("predictions/");
      const f = fc.find((x) => x.id === p.forecast_id)!;
      expect(f).toBeTruthy();
    }
    const link = preds.find((p) => p.kind === "link")!;
    expect(link.station).toBe("ST04");
    expect(link.suggested.action).toBe("inspect_link");
  });

  it("dismisses, restores and plans predictions with the transitions the service allows", async () => {
    const [p] = (await call("/predictions?state=open", predictionsResponseSchema)).body.predictions;
    const id = p!.id;
    expect((await call(`/predictions/${id}/dismiss`, z.unknown(), send({}))).status).toBe(400);
    const dismissed = await call(`/predictions/${id}/dismiss`, predictionSchema, send({ reason: "Battery replaced last week" }));
    expect(dismissed.body.state).toBe("dismissed");
    expect(dismissed.body.dismissed_reason).toBe("Battery replaced last week");
    expect((await call(`/predictions/${id}/dismiss`, z.unknown(), send({ reason: "again" }))).status).toBe(409);
    expect((await call(`/predictions/${id}/restore`, predictionSchema, send({}))).body.state).toBe("open");
    expect((await call(`/predictions/${id}/restore`, z.unknown(), send({}))).status).toBe(409);
    expect((await call(`/predictions/${id}/task`, z.unknown(), send({}))).status).toBe(400);
    const planned = await call(`/predictions/${id}/task`, predictionSchema, send({ task_id: "tsk-1", task_name: "tasks/tsk-1" }));
    expect(planned.body.state).toBe("planned");
    expect(planned.body.task_id).toBe("tsk-1");
    expect((await call(`/predictions/${id}/task`, z.unknown(), send({ task_id: "tsk-2" }))).status).toBe(409);
    expect((await call(`/predictions/${id}/dismiss`, z.unknown(), send({ reason: "no" }))).status).toBe(409);
    expect((await call(`/predictions/nope`, z.unknown())).status).toBe(404);
  });
});
