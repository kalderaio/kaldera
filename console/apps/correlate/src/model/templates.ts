import type { CorrelateKey } from "../messages";
import { emptySpec, type Lane, type Series, type Spec } from "./spec";

type Part = Partial<Series> & { source: string; scale?: Lane["scale"] };

/** Series are named by their place in the volcano's own lists; the slots are resolved when a board starts from one. */
function compose(days: number, parts: Part[], pair?: [number, number], marks: Spec["marks"] = ["levels", "eruptions"]): Spec {
  const lanes: Lane[] = parts.map(({ scale, ...p }, i) => ({
    id: `l${i}`, height: "medium", scale: scale ?? "value",
    // An unknown target falls to the slot; "" is the source's whole.
    series: [{ id: `s${i}`, target: p.slot === undefined ? "" : "?", slot: 0, style: "line", transform: "none", color: (i % 8) + 1, shift: 0, ...p }],
  }));
  return { ...emptySpec(), range: { kind: "last", days }, marks, lanes, pair: pair ? { a: `s${pair[0]}`, b: `s${pair[1]}`, lag: 0 } : null };
}

const quakes: Part = { source: "quakes", style: "bars" };
const so2: Part = { source: "so2", style: "dots" };
const heat: Part = { source: "radiative_power", style: "bars" };

export const BUILT_IN: { id: string; title: CorrelateKey; body: CorrelateKey; spec: Spec }[] = [
  { id: "overview", title: "tpl_overview", body: "tpl_overview_body", spec: compose(90, [quakes, { source: "rsam", slot: 0 }, { source: "tilt", slot: 0 }, so2, heat], [2, 0]) },
  { id: "dome", title: "tpl_dome", body: "tpl_dome_body", spec: compose(90, [quakes, { source: "explosions", style: "bars" }, { source: "thermal", slot: 0 }, heat, { source: "baseline", slot: 0 }], [4, 0], ["levels", "eruptions", "observations"]) },
  { id: "rain", title: "tpl_rain", body: "tpl_rain_body", spec: { ...compose(30, [{ source: "rain", slot: 0, style: "bars" }, { source: "rsam", slot: 0 }, quakes], [0, 1]), step: "day" } },
  { id: "pressure", title: "tpl_pressure", body: "tpl_pressure_body", spec: compose(180, [so2, { source: "gas_ratio", slot: 0, style: "dots" }, { source: "gnss", slot: 0 }, { source: "tilt", slot: 0 }], [2, 0]) },
  { id: "buildup", title: "tpl_buildup", body: "tpl_buildup_body", spec: compose(365, [{ source: "quakes", transform: "cumulative" }, { source: "energy", transform: "cumulative" }, { source: "velocity_change" }, { source: "gnss", slot: 0 }], [3, 2]) },
];
