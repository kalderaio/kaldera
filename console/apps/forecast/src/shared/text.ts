import type { Condition, Criterion } from "../api/schemas";
import { hoursText, num, type FT } from "./frame";
import { needed } from "./rules";

const OP_TEXT: Record<string, string> = { ">": ">", ">=": "≥", "<": "<", "<=": "≤" };
export const opText = (op: string) => OP_TEXT[op] ?? op;

const KIND_KEYS = ["event_rate", "rsam", "dr", "so2_flux", "tilt", "family_rate", "dvv", "tilt_rate"] as const;
export function kindText(t: FT, kind: string): string {
  return (KIND_KEYS as readonly string[]).includes(kind) ? t(`kind_${kind as (typeof KIND_KEYS)[number]}`) : kind;
}

export function inputText(t: FT, c: Pick<Condition, "input">): string {
  const i = c.input;
  const base = i.kind === "dr" ? `${kindText(t, i.kind)} (${t(`waveShort_${i.wave ?? "surface"}`)})` : kindText(t, i.kind);
  if (i.station) return `${base} ${i.station}`;
  if (i.types?.length) return `${base} (${i.types.join(", ")})`;
  if (i.family) return `${base} ${i.family}`;
  if (i.pair) return `${base} ${i.pair}`;
  if (i.kind === "dvv") return t("inputCombined", { what: base });
  if (i.kind === "event_rate") return t("inputAllTypes", { what: base });
  if (i.kind === "family_rate") return t("inputAllFamilies", { what: base });
  return base;
}

/** What the condition measures, e.g. "mean over 24 h ≥ 300 t/d". */
export function measureText(t: FT, c: Condition, unit: string): string {
  const w = hoursText(t, c.window_h);
  const v = num(c.value, 3);
  const op = opText(c.op);
  switch (c.measure) {
    case "count":
      return t("mCount", { w, op, v });
    case "mean":
      return t("mMean", { w, op, v, unit });
    case "max":
      return t("mMax", { w, op, v, unit });
    case "min":
      return t("mMin", { w, op, v, unit });
    case "last":
      return t("mLast", { w, op, v, unit });
    case "rate":
      return t("mRate", { w, op, v, unit });
    case "ratio":
      return t("mRatio", { w, op, v, b: hoursText(t, c.baseline_h || c.window_h * 4) });
  }
}

/** The combiner: AND, OR or "2 of 3". */
export function combinerText(t: FT, r: Pick<Criterion, "match" | "at_least" | "conditions">): string {
  if (r.conditions.length < 2) return "";
  return r.match === "all" ? t("andWord") : r.match === "any" ? t("orWord") : t("kOfN", { k: needed(r), n: r.conditions.length });
}

/** The whole rule in one sentence, for screen readers and the rule list. */
export function ruleSentence(t: FT, r: Criterion, unitOf: (kind: string) => string): string {
  const parts = r.conditions.map((c) => `${inputText(t, c)} ${measureText(t, c, unitOf(c.input.kind))}`);
  const hold = r.hold_h > 0 ? t("sentenceHold", { h: hoursText(t, r.hold_h) }) : "";
  const join = r.match === "all" ? t("andWord") : r.match === "any" ? t("orWord") : ";";
  const head = r.match === "at_least" ? t("sentenceAtLeast", { k: needed(r), n: r.conditions.length }) : "";
  return t("sentence", { rule: r.display_name, severity: t(`sev_${r.severity}`), conditions: `${head}${parts.join(` ${join} `)}`, hold });
}
