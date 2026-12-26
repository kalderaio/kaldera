import { useMemo } from "react";
import type { Series, Step } from "../model/spec";
import { SMOOTH_BINS } from "../model/grid";
import { sourceOf } from "../api/sources";
import type { SourceTargets } from "../api/data";
import type { CT } from "../text";

export type Names = {
  /** The measurement and where it is made: "Tilt, ST02 radial". */
  name: (s: Pick<Series, "source" | "target">) => string;
  /** With how it is shown: "Earthquakes, running total". */
  full: (s: Series) => string;
  target: (s: Pick<Series, "source" | "target">) => string;
  unit: (s: Series) => string;
  shift: (n: number) => string;
  steps: (n: number) => string;
};

/** Names and units of series, from the volcano's own lists. */
export function useNames(t: CT, targets: Map<string, SourceTargets>, step: Step): Names {
  return useMemo(() => {
    const find = (s: Pick<Series, "source" | "target">) => targets.get(s.source)?.targets.find((x) => x.id === s.target);
    const steps = (n: number) => t(`units_${step}`, { n: Math.abs(n) });
    const target: Names["target"] = (s) => {
      if (s.target === "") return s.source === "quakes" || s.source === "energy" ? t("allTypes") : s.source === "velocity_change" ? t("allPairs") : "";
      return find(s)?.label ?? s.target.replace(/^FDSN:/, "");
    };
    const name: Names["name"] = (s) => {
      const source = sourceOf(s.source);
      const where = target(s);
      const what = source ? t(source.label) : t("unknownSource");
      if (s.source === "scalar") return where;
      return where && !(s.target === "" && s.source !== "velocity_change") ? `${what}, ${where}` : what;
    };
    const shift: Names["shift"] = (n) => t(n > 0 ? "later" : "earlier", { n: Math.abs(n), unit: steps(n) });
    return {
      target,
      name,
      shift,
      steps,
      full: (s) => [name(s), s.transform === "none" ? "" : t(`sfx_${s.transform}`), s.shift ? shift(s.shift) : ""].filter(Boolean).join(", "),
      unit: (s) => {
        const source = sourceOf(s.source);
        const own = find(s)?.unit ?? source?.unit ?? "";
        if (source?.bins !== "sum") return own;
        return s.transform === "cumulative" ? own : `${own} ${t(`perStep_${step}`)}`.trim();
      },
    };
  }, [t, targets, step]);
}

export const transformName = (t: CT, how: Series["transform"]) => t(`tr_${how}`, { n: SMOOTH_BINS });
export const colorOf = (s: Pick<Series, "color">) => `var(--cor-${s.color})`;
