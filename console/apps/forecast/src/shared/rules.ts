import type { Condition, CriteriaInputs, Criterion, Measure } from "../api/schemas";

export const RULE_ID_RE = /^[a-z0-9][a-z0-9-]{0,47}$/;
const STATION_RE = /^[A-Z0-9]{1,8}\.[A-Z0-9-]{1,8}$/;
export const MAX_CONDITIONS = 8;

export type Kind = CriteriaInputs["kinds"][number];

/** A rule id from its name: lower-case letters, digits and dashes, not one of taken. */
export function slugId(name: string, taken: string[]): string {
  const base =
    name
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "rule";
  let id = base;
  for (let i = 2; taken.includes(id); i++) id = `${base}-${i}`;
  return id;
}

export function newCondition(kinds: Kind[]): Condition {
  const k = kinds.find((x) => x.kind === "event_rate") ?? kinds[0];
  return { input: { kind: k?.kind ?? "event_rate" }, measure: k?.count ? "count" : "mean", window_h: 24, op: ">", value: 0 };
}

export function newRule(kinds: Kind[], taken: string[], name: string): Criterion {
  return { id: slugId(name, taken), display_name: name, description: "", enabled: false, severity: "high", match: "all", hold_h: 0, conditions: [newCondition(kinds)] };
}

/** The measures a kind allows: count only for event series. */
export const measuresFor = (k: Kind | undefined): Measure[] => (k?.count ? ["count", "mean", "max", "min", "last", "rate", "ratio"] : ["mean", "max", "min", "last", "rate", "ratio"]);

/** A condition after its input kind changed: keep only what the new kind takes. */
export function withKind(c: Condition, k: Kind): Condition {
  if (c.input.kind === k.kind) return c;
  return { ...c, input: { kind: k.kind }, measure: k.count ? "count" : c.measure === "count" ? "mean" : c.measure };
}

/** The rule as the alarm system takes it: fields that do not apply left out. */
export function cleanRule(r: Criterion, kinds: Kind[]): Criterion {
  const out: Criterion = { ...r, display_name: r.display_name.trim(), conditions: r.conditions.map((c) => cleanCondition(c, kinds)) };
  if (r.match !== "at_least") delete out.at_least;
  return out;
}

function cleanCondition(c: Condition, kinds: Kind[]): Condition {
  const k = kinds.find((x) => x.kind === c.input.kind);
  const input: Condition["input"] = { kind: c.input.kind };
  if (k?.station !== "none" && c.input.station) input.station = c.input.station;
  if (c.input.kind === "event_rate" && c.input.types?.length) input.types = c.input.types;
  if (c.input.kind === "family_rate" && c.input.family) input.family = c.input.family;
  if (c.input.kind === "dvv" && c.input.pair) input.pair = c.input.pair;
  if (c.input.wave && k?.waves.includes(c.input.wave) && c.input.wave !== k.waves[0]) input.wave = c.input.wave;
  const out: Condition = { input, measure: c.measure, window_h: c.window_h, op: c.op, value: c.value };
  if (c.measure === "ratio" && c.baseline_h) out.baseline_h = c.baseline_h;
  return out;
}

export type Problem =
  | { key: "name" }
  | { key: "id" }
  | { key: "idTaken" }
  | { key: "conditions" }
  | { key: "atLeast" }
  | { key: "hold" }
  | { key: "station"; n: number }
  | { key: "measure"; n: number }
  | { key: "window"; n: number }
  | { key: "baseline"; n: number }
  | { key: "value"; n: number };

/** What the alarm system would refuse in the rule, checked before it is sent. */
export function ruleProblems(r: Criterion, kinds: Kind[], otherIds: string[]): Problem[] {
  const out: Problem[] = [];
  const name = r.display_name.trim();
  if (!name || name.length > 120) out.push({ key: "name" });
  if (!RULE_ID_RE.test(r.id)) out.push({ key: "id" });
  else if (otherIds.includes(r.id)) out.push({ key: "idTaken" });
  if (r.conditions.length < 1 || r.conditions.length > MAX_CONDITIONS) out.push({ key: "conditions" });
  if (r.match === "at_least" && !(Number.isInteger(r.at_least) && r.at_least! >= 1 && r.at_least! <= r.conditions.length)) out.push({ key: "atLeast" });
  if (!(r.hold_h >= 0 && r.hold_h <= 72)) out.push({ key: "hold" });
  r.conditions.forEach((c, i) => {
    const n = i + 1;
    const k = kinds.find((x) => x.kind === c.input.kind);
    if (k?.station === "required" && !STATION_RE.test(c.input.station ?? "")) out.push({ key: "station", n });
    if (c.measure === "count" && !k?.count) out.push({ key: "measure", n });
    if (!(c.window_h >= 0.25 && c.window_h <= 2160)) out.push({ key: "window", n });
    if (c.measure === "ratio" && c.baseline_h !== undefined && c.baseline_h !== 0 && !(c.baseline_h >= c.window_h && c.baseline_h <= 8760)) out.push({ key: "baseline", n });
    if (!Number.isFinite(c.value) || Math.abs(c.value) > 1e12) out.push({ key: "value", n });
  });
  return out;
}

/** How many conditions must hold for the rule to fire. */
export const needed = (r: Pick<Criterion, "match" | "at_least" | "conditions">) => (r.match === "all" ? r.conditions.length : r.match === "any" ? 1 : Math.max(1, r.at_least ?? 1));

/** Where a value sits against its threshold, 0 to 1 with the threshold at 0.5, for a gauge. */
export function gaugeFill(value: number | null, threshold: number, op: string): number {
  if (value === null || !Number.isFinite(value)) return 0;
  const ref = Math.abs(threshold) > 1e-12 ? Math.abs(threshold) : Math.max(Math.abs(value), 1);
  const f = 0.5 + (value - threshold) / (2 * ref);
  const clamped = Math.max(0, Math.min(1, f));
  return op.startsWith("<") ? 1 - clamped : clamped;
}

/** Spans of consecutive true flags as [first, last] index pairs. */
export function runs(flags: boolean[]): [number, number][] {
  const out: [number, number][] = [];
  let s = -1;
  flags.forEach((f, i) => {
    if (f && s < 0) s = i;
    if (!f && s >= 0) {
      out.push([s, i - 1]);
      s = -1;
    }
  });
  if (s >= 0) out.push([s, flags.length - 1]);
  return out;
}
