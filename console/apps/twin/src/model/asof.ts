/**
 * "As of" a time: state is kept as keyframes (whole snapshots at intervals) and the changes between them, so the
 * state at any time is the keyframe before it with the later changes applied in order.
 */
import type { Condition, Metrics, NodeState, Snapshot, Timeline } from "../api/schemas";

export type StateChange = { at: string; node_id: string; condition?: Condition; reasons?: string[]; metrics?: Partial<Metrics> };

const EMPTY_METRICS: Metrics = { battery_v: null, temperature_c: null, latency_s: null, completeness_pct: null, mass_max_pct: null, rtt_ms: null, loss_pct: null, storage_pct: null, noise_db: null };

export function stateAt(keyframes: Snapshot[], changes: StateChange[], at: string): Map<string, NodeState> {
  const t = Date.parse(at);
  const base = [...keyframes].filter((k) => Date.parse(k.at) <= t).sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0];
  const state = new Map<string, NodeState>((base?.nodes ?? []).map((n) => [n.id, structuredClone(n)]));
  const from = base ? Date.parse(base.at) : -Infinity;
  const apply = changes.filter((c) => Date.parse(c.at) > from && Date.parse(c.at) <= t).sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  for (const c of apply) {
    const prev = state.get(c.node_id) ?? { id: c.node_id, condition: "unknown" as Condition, reasons: [], metrics: null, reported: null, desired: null };
    state.set(c.node_id, {
      ...prev,
      condition: c.condition ?? prev.condition,
      reasons: c.reasons ?? (c.condition && c.condition !== prev.condition ? [] : prev.reasons),
      metrics: c.metrics ? { ...(prev.metrics ?? EMPTY_METRICS), ...c.metrics } : prev.metrics,
    });
  }
  return state;
}

export const CONDITION_CHAR: Record<Condition, string> = { ok: "o", degraded: "d", down: "x", unknown: "u", planned: "p" };
const CHAR_CONDITION: Record<string, Condition> = { o: "ok", d: "degraded", x: "down", u: "unknown", p: "planned" };
export const charCondition = (c: string | undefined): Condition => CHAR_CONDITION[c ?? "u"] ?? "unknown";

/** The step of the timeline that holds t (the last one for a time after it, the first for one before). */
export function stepIndex(tl: Timeline, t: number): number {
  const from = Date.parse(tl.from);
  const i = Math.floor((t - from) / (tl.step_s * 1000));
  return Math.max(0, Math.min(tl.times.length - 1, i));
}

export function conditionAt(tl: Timeline, id: string, t: number): Condition {
  return charCondition(tl.nodes[id]?.[stepIndex(tl, t)]);
}

/** Every change of condition in the timeline: node, when, from and to. */
export function transitions(tl: Timeline): { node_id: string; at: string; from: Condition; to: Condition }[] {
  const out: { node_id: string; at: string; from: Condition; to: Condition }[] = [];
  for (const [id, row] of Object.entries(tl.nodes)) {
    for (let i = 1; i < row.length; i++) {
      if (row[i] !== row[i - 1]) out.push({ node_id: id, at: tl.times[i]!, from: charCondition(row[i - 1]), to: charCondition(row[i]) });
    }
  }
  return out.sort((a, b) => a.at.localeCompare(b.at) || a.node_id.localeCompare(b.node_id));
}

/** Nodes whose condition differs between two snapshots. */
export function diffConditions(a: Map<string, NodeState> | NodeState[], b: Map<string, NodeState> | NodeState[]): { id: string; from: Condition; to: Condition }[] {
  const ma = a instanceof Map ? a : new Map(a.map((n) => [n.id, n]));
  const mb = b instanceof Map ? b : new Map(b.map((n) => [n.id, n]));
  const ids = [...new Set([...ma.keys(), ...mb.keys()])].sort();
  return ids
    .map((id) => ({ id, from: ma.get(id)?.condition ?? "unknown", to: mb.get(id)?.condition ?? "unknown" }))
    .filter((d) => d.from !== d.to);
}

/** Share of time in each condition over a timeline row, for a node's availability. */
export function availability(row: string): Record<Condition, number> {
  const out: Record<Condition, number> = { ok: 0, degraded: 0, down: 0, unknown: 0, planned: 0 };
  if (!row) return out;
  for (const c of row) out[charCondition(c)] += 1 / row.length;
  return out;
}
