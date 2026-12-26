import { z } from "zod";

export const STEPS = ["auto", "hour", "day", "week"] as const;
export const MARKS = ["levels", "eruptions", "observations", "maintenance"] as const;
export const HEIGHTS = ["small", "medium", "large"] as const;
export const SCALES = ["value", "log", "common"] as const;
export const STYLES = ["bars", "line", "dots"] as const;
export const TRANSFORMS = ["none", "cumulative", "change", "smooth"] as const;
export const MAX_LANES = 16;
export const MAX_SERIES = 8;
export const MAX_DAYS = 366;

const list = <T extends z.ZodTypeAny>(item: T) => z.array(item).nullish().transform((v) => v ?? []);

export const seriesSchema = z.object({
  id: z.string(),
  source: z.string(),
  target: z.string(),
  slot: z.number(),
  style: z.enum(STYLES),
  transform: z.enum(TRANSFORMS),
  color: z.number(),
  shift: z.number(),
});
export const laneSchema = z.object({ id: z.string(), height: z.enum(HEIGHTS), scale: z.enum(SCALES), series: list(seriesSchema) });
export const rangeSchema = z.object({ kind: z.enum(["last", "fixed"]), days: z.number().optional(), from: z.string().optional(), to: z.string().optional() });
export const noteSchema = z.object({ id: z.string(), from: z.string(), to: z.string(), text: z.string(), by: z.string().optional() });
export const specSchema = z.object({
  range: rangeSchema,
  step: z.enum(STEPS),
  marks: list(z.enum(MARKS)),
  lanes: list(laneSchema),
  pair: z.object({ a: z.string(), b: z.string(), lag: z.number() }).nullish().transform((v) => v ?? null),
  compare: z.object({ from: z.string(), label: z.string().default("") }).nullish().transform((v) => v ?? null),
  notes: list(noteSchema),
});

export type Series = z.infer<typeof seriesSchema>;
export type Lane = z.infer<typeof laneSchema>;
export type Range = z.infer<typeof rangeSchema>;
export type Note = z.infer<typeof noteSchema>;
export type Spec = z.infer<typeof specSchema>;
export type Mark = (typeof MARKS)[number];
export type Step = Exclude<(typeof STEPS)[number], "auto">;
export type Transform = (typeof TRANSFORMS)[number];

export const emptySpec = (): Spec => ({ range: { kind: "last", days: 90 }, step: "auto", marks: ["levels", "eruptions"], lanes: [], pair: null, compare: null, notes: [] });

let n = 0;
export const newId = (prefix: string) => `${prefix}-${Date.now().toString(36)}${(n++).toString(36)}`;

export const allSeries = (s: Spec): Series[] => s.lanes.flatMap((l) => l.series);
export const findSeries = (s: Spec, id: string): Series | undefined => allSeries(s).find((x) => x.id === id);

/** The colour the board uses least, and one the lane does not use yet. */
export function freeColor(spec: Spec, lane?: Lane): number {
  const used = new Set(lane?.series.map((s) => s.color));
  const times = (c: number) => allSeries(spec).filter((s) => s.color === c).length;
  const slots = [1, 2, 3, 4, 5, 6, 7, 8].filter((c) => !used.has(c));
  return slots.reduce((best, c) => (times(c) < times(best) ? c : best), slots[0] ?? 1);
}

/** Drops empty lanes and a pair whose series are gone. */
function tidy(spec: Spec): Spec {
  const lanes = spec.lanes.filter((l) => l.series.length > 0);
  const ids = new Set(lanes.flatMap((l) => l.series.map((s) => s.id)));
  return { ...spec, lanes, pair: spec.pair && ids.has(spec.pair.a) && ids.has(spec.pair.b) ? spec.pair : null };
}

export type NewSeries = Pick<Series, "source" | "target" | "slot" | "style"> & Partial<Series> & { scale?: Lane["scale"] };

/** Adds a series to a lane, or in a lane of its own. */
export function addSeries(spec: Spec, { scale, ...input }: NewSeries, laneId?: string): Spec {
  const lane = spec.lanes.find((l) => l.id === laneId);
  if (lane ? lane.series.length >= MAX_SERIES : spec.lanes.length >= MAX_LANES) return spec;
  const series: Series = { id: newId("s"), transform: "none", shift: 0, color: freeColor(spec, lane), ...input };
  if (lane) return { ...spec, lanes: spec.lanes.map((l) => (l === lane ? { ...l, series: [...l.series, series] } : l)) };
  return { ...spec, lanes: [...spec.lanes, { id: newId("l"), height: "medium", scale: scale ?? "value", series: [series] }] };
}

export function removeSeries(spec: Spec, id: string): Spec {
  return tidy({ ...spec, lanes: spec.lanes.map((l) => ({ ...l, series: l.series.filter((s) => s.id !== id) })) });
}

export const removeLane = (spec: Spec, id: string): Spec => tidy({ ...spec, lanes: spec.lanes.filter((l) => l.id !== id) });

/** Moves a series over another lane, or (null) into a lane of its own under the one it was in. */
export function moveSeries(spec: Spec, id: string, to: string | null): Spec {
  const series = findSeries(spec, id);
  const from = spec.lanes.findIndex((l) => l.series.some((s) => s.id === id));
  if (!series || from < 0 || spec.lanes[from]!.id === to) return spec;
  const target = spec.lanes.find((l) => l.id === to);
  if (target ? target.series.length >= MAX_SERIES : spec.lanes.length >= MAX_LANES || spec.lanes[from]!.series.length === 1) return spec;
  const lanes = spec.lanes.map((l) => ({ ...l, series: l.series.filter((s) => s.id !== id) }));
  if (target) {
    const color = target.series.some((s) => s.color === series.color) ? freeColor(spec, target) : series.color;
    return tidy({ ...spec, lanes: lanes.map((l) => (l.id === to ? { ...l, series: [...l.series, { ...series, color }] } : l)) });
  }
  lanes.splice(from + 1, 0, { id: newId("l"), height: "medium", scale: "value", series: [series] });
  return tidy({ ...spec, lanes });
}

export function moveLane(spec: Spec, id: string, by: 1 | -1): Spec {
  const i = spec.lanes.findIndex((l) => l.id === id);
  const j = i + by;
  if (i < 0 || j < 0 || j >= spec.lanes.length) return spec;
  const lanes = [...spec.lanes];
  [lanes[i], lanes[j]] = [lanes[j]!, lanes[i]!];
  return { ...spec, lanes };
}

export const changeLane = (spec: Spec, id: string, change: Partial<Lane>): Spec => ({ ...spec, lanes: spec.lanes.map((l) => (l.id === id ? { ...l, ...change } : l)) });

export const changeSeries = (spec: Spec, id: string, change: Partial<Series>): Spec => ({
  ...spec,
  lanes: spec.lanes.map((l) => ({ ...l, series: l.series.map((s) => (s.id === id ? { ...s, ...change } : s)) })),
});

/** What a template keeps: the composition, without what belongs to one volcano or one time. */
export function toTemplate(spec: Spec, days: number): Spec {
  return { ...spec, range: { kind: "last", days: spec.range.kind === "last" ? (spec.range.days ?? days) : Math.min(MAX_DAYS, Math.max(1, Math.round(days))) }, notes: [], compare: null };
}

/**
 * A new board's composition from a template: each series goes to the same target when the volcano has it, else to the
 * one in the same place of the list. What the volcano does not measure is left out and named in `missing`.
 */
export function fromTemplate(spec: Spec, targets: (source: string) => { id: string }[]): { spec: Spec; missing: string[] } {
  const missing: string[] = [];
  const taken = new Set<string>();
  const ids = new Map<string, string>();
  const lanes = spec.lanes.map((l) => ({
    ...l,
    id: newId("l"),
    series: l.series.flatMap((s) => {
      const list = targets(s.source);
      const at = list.findIndex((t) => t.id === s.target);
      const slot = at >= 0 ? at : s.slot;
      const found = list[slot];
      const key = `${l.id} ${s.source} ${found?.id} ${s.transform}`;
      if (!found || taken.has(key)) {
        if (!found) missing.push(s.source);
        return [];
      }
      taken.add(key);
      const id = newId("s");
      ids.set(s.id, id);
      return [{ ...s, id, slot, target: found.id }];
    }),
  }));
  const pair = spec.pair && ids.has(spec.pair.a) && ids.has(spec.pair.b) ? { ...spec.pair, a: ids.get(spec.pair.a)!, b: ids.get(spec.pair.b)! } : null;
  return { spec: tidy({ ...spec, lanes, pair, notes: [], compare: null }), missing: [...new Set(missing)] };
}
