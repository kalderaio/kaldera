import { MockApi, MockError, mockId, mockStore, registerMockApi, reply, resourceName } from "@openkaldera/sdk";
import type { Scenario } from "../api/schemas";
import { TWIN_API } from "../api/paths";
import { changes, forecasts, impact, predictions, resetWorld, snapshotAt, summary, timeline, world, type PredictionState } from "./engine";
import { HISTORY_DAYS } from "./synth";
import { clearSourceCache } from "./sources";

type Store = { scenarios: Scenario[]; predictions: PredictionState };

const DAY = 86_400_000;
export const twinStore = mockStore<Store>("twin", () => ({ scenarios: [], predictions: { dismissed: {}, tasks: {} } }));

/** The signed-in person, as the service would know them from the token. */
let actor = "you";
export const setTwinActor = (who: string) => {
  actor = who || "you";
};

function time(q: URLSearchParams, key: string, fallback: number): number {
  const v = q.get(key);
  if (!v) return fallback;
  const t = Date.parse(v);
  if (Number.isNaN(t)) throw new MockError(400, `${key} is not an RFC 3339 time`);
  return t;
}

function window(q: URLSearchParams, now: number, defaultDays: number): { from: number; to: number } {
  const to = Math.min(now, time(q, "to", now));
  const from = time(q, "from", to - defaultDays * DAY);
  if (from >= to) throw new MockError(400, "from must be before to");
  if (from < now - HISTORY_DAYS * DAY - DAY) throw new MockError(422, `history is kept for ${HISTORY_DAYS} days`);
  return { from: Math.max(from, now - HISTORY_DAYS * DAY), to };
}

function asOf(q: URLSearchParams, now: number): number {
  const at = time(q, "at", now);
  if (at > now + 60_000) throw new MockError(422, "at is in the future");
  if (at < now - HISTORY_DAYS * DAY) throw new MockError(422, `history is kept for ${HISTORY_DAYS} days`);
  return at;
}

function failedList(w: Awaited<ReturnType<typeof world>>, v: unknown): string[] {
  if (!Array.isArray(v) || v.length === 0) throw new MockError(400, "failed lists at least one node");
  if (v.length > 20) throw new MockError(400, "failed lists at most 20 nodes");
  const ids = [...new Set(v.map(String))];
  const unknown = ids.filter((id) => !w.graph.nodes.some((n) => n.id === id));
  if (unknown.length) throw new MockError(422, `unknown node: ${unknown.join(", ")}`);
  if (ids.includes("platform")) throw new MockError(422, "the platform itself cannot be failed here");
  return ids;
}

function scenarioInput(body: unknown, partial: boolean): { title?: string; description?: string; failed?: unknown } {
  const b = (body ?? {}) as Record<string, unknown>;
  const title = typeof b.title === "string" ? b.title.trim() : undefined;
  if (!partial || title !== undefined) {
    if (!title) throw new MockError(400, "title is required");
    if (title.length > 120) throw new MockError(400, "title is at most 120 characters");
  }
  const description = typeof b.description === "string" ? b.description.trim() : undefined;
  if (description && description.length > 2000) throw new MockError(400, "description is at most 2000 characters");
  return { title, description, failed: b.failed };
}

export function twinMockApi(opts: { latencyMs?: number } = {}): MockApi {
  const api = new MockApi(TWIN_API, opts);

  api.get("/graph", async () => (await world()).graph);

  api.get("/snapshot", async ({ query }) => {
    const w = await world();
    return snapshotAt(w, asOf(query, w.now));
  });

  api.get("/timeline", async ({ query }) => {
    const w = await world();
    const { from, to } = window(query, w.now, 7);
    const step = Number(query.get("step_s") ?? 3600);
    if (!Number.isFinite(step) || step < 3600 || step % 3600 !== 0) throw new MockError(400, "step_s is a whole number of hours, at least 3600");
    if ((to - from) / (step * 1000) > 2000) throw new MockError(400, "at most 2000 steps");
    return timeline(w, from, to, step);
  });

  api.get("/changes", async ({ query }) => {
    const w = await world();
    const { from, to } = window(query, w.now, 7);
    const node = query.get("node") ?? undefined;
    if (node && !w.graph.nodes.some((n) => n.id === node)) throw new MockError(404, "no such node");
    return { from: new Date(from).toISOString(), to: new Date(to).toISOString(), changes: await changes(w, from, to, node) };
  });

  api.get("/summary", async ({ query }) => {
    const w = await world();
    const fc = forecasts(w);
    return summary(w, asOf(query, w.now), predictions(w, fc, twinStore.get().predictions), fc);
  });

  api.post("/impact", async ({ body }) => {
    const w = await world();
    const b = (body ?? {}) as { failed?: unknown; at?: unknown };
    const at = typeof b.at === "string" ? asOf(new URLSearchParams({ at: b.at }), w.now) : w.now;
    return impact(w, failedList(w, b.failed), at);
  });

  api.get("/scenarios", () => ({ scenarios: [...twinStore.get().scenarios].sort((a, b) => b.updated_at.localeCompare(a.updated_at)) }));
  api.get("/scenarios/{id}", ({ params }) => {
    const s = twinStore.get().scenarios.find((x) => x.id === params.id);
    if (!s) throw new MockError(404, "no such scenario");
    return s;
  });
  api.post("/scenarios", async ({ body }) => {
    const w = await world();
    const input = scenarioInput(body, false);
    const failed = failedList(w, input.failed);
    const now = new Date().toISOString();
    const id = mockId("sc");
    const s: Scenario = { id, name: resourceName("twin_scenario", id) ?? "", title: input.title!, description: input.description ?? "", failed, summary: (await impact(w, failed, w.now)).summary, created_at: now, created_by: actor, updated_at: now };
    twinStore.update((st) => ({ ...st, scenarios: [...st.scenarios, s] }));
    return reply(201, s);
  });
  api.patch("/scenarios/{id}", async ({ params, body }) => {
    const w = await world();
    const prev = twinStore.get().scenarios.find((x) => x.id === params.id);
    if (!prev) throw new MockError(404, "no such scenario");
    const input = scenarioInput(body, true);
    const failed = input.failed === undefined ? prev.failed : failedList(w, input.failed);
    const next: Scenario = { ...prev, title: input.title ?? prev.title, description: input.description ?? prev.description, failed, summary: (await impact(w, failed, w.now)).summary, updated_at: new Date().toISOString() };
    twinStore.update((st) => ({ ...st, scenarios: st.scenarios.map((x) => (x.id === prev.id ? next : x)) }));
    return next;
  });
  api.delete("/scenarios/{id}", ({ params }) => {
    if (!twinStore.get().scenarios.some((x) => x.id === params.id)) throw new MockError(404, "no such scenario");
    twinStore.update((st) => ({ ...st, scenarios: st.scenarios.filter((x) => x.id !== params.id) }));
    return reply(204);
  });

  api.get("/forecasts", async ({ query }) => {
    const w = await world();
    const node = query.get("node");
    const station = query.get("station");
    return { forecasts: forecasts(w).filter((f) => (!node || f.node_id === node) && (!station || f.station === station)) };
  });

  const allPredictions = async () => {
    const w = await world();
    return predictions(w, forecasts(w), twinStore.get().predictions);
  };
  const onePrediction = async (id: string) => {
    const p = (await allPredictions()).find((x) => x.id === id);
    if (!p) throw new MockError(404, "no such prediction");
    return p;
  };
  api.get("/predictions", async ({ query }) => {
    const state = query.get("state");
    const station = query.get("station");
    return { predictions: (await allPredictions()).filter((p) => (!state || p.state === state) && (!station || p.station === station || p.node_id === station)) };
  });
  api.get("/predictions/{id}", ({ params }) => onePrediction(params.id!));
  api.post("/predictions/{id}/dismiss", async ({ params, body }) => {
    const p = await onePrediction(params.id!);
    if (p.state === "planned") throw new MockError(409, "a planned prediction has a Planner task; close the task instead");
    if (p.state === "dismissed") throw new MockError(409, "already dismissed");
    const reason = typeof (body as { reason?: unknown })?.reason === "string" ? (body as { reason: string }).reason.trim() : "";
    if (!reason) throw new MockError(400, "reason is required");
    if (reason.length > 500) throw new MockError(400, "reason is at most 500 characters");
    twinStore.update((st) => ({ ...st, predictions: { ...st.predictions, dismissed: { ...st.predictions.dismissed, [p.id]: { reason, by: actor, at: new Date().toISOString() } } } }));
    return onePrediction(p.id);
  });
  api.post("/predictions/{id}/restore", async ({ params }) => {
    const p = await onePrediction(params.id!);
    if (p.state !== "dismissed") throw new MockError(409, "only a dismissed prediction can be restored");
    twinStore.update((st) => {
      const { [p.id]: _gone, ...rest } = st.predictions.dismissed;
      return { ...st, predictions: { ...st.predictions, dismissed: rest } };
    });
    return onePrediction(p.id);
  });
  api.post("/predictions/{id}/task", async ({ params, body }) => {
    const p = await onePrediction(params.id!);
    const b = (body ?? {}) as { task_id?: unknown; task_name?: unknown };
    if (typeof b.task_id !== "string" || !b.task_id) throw new MockError(400, "task_id is required");
    if (p.state === "planned") throw new MockError(409, "a Planner task is already recorded for this prediction");
    twinStore.update((st) => {
      const { [p.id]: _gone, ...rest } = st.predictions.dismissed;
      return { ...st, predictions: { dismissed: rest, tasks: { ...st.predictions.tasks, [p.id]: { task_id: b.task_id as string, task_name: typeof b.task_name === "string" ? b.task_name : "" } } } };
    });
    return onePrediction(p.id);
  });

  // The volcano part has no fixture here: tests answer it through fetch from recorded service answers.
  const owns = api.owns.bind(api);
  api.owns = (path: string) => owns(path) && !path.startsWith(`${TWIN_API}/volcanoes`);
  return api;
}

registerMockApi(twinMockApi());

export function resetTwinMock() {
  twinStore.reset();
  resetWorld();
  clearSourceCache();
}
