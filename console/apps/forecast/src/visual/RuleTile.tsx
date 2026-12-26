import clsx from "clsx";
import { Badge } from "@openkaldera/ui";
import type { ConditionState, Criterion, Severity } from "../api/schemas";
import { hoursText, num, shortInZone, useFT } from "../shared/frame";
import { gaugeFill, needed } from "../shared/rules";
import { combinerText, inputText, measureText, opText } from "../shared/text";

export const SEV_TONE: Record<Severity, "bad" | "warn" | "info" | "neutral"> = { critical: "bad", high: "bad", medium: "warn", low: "info" };

/** A bar with the threshold in the middle: filled to where the value is, coloured when the condition holds. */
export function Gauge({ value, threshold, op, met, noData, label }: { value: number | null; threshold: number; op: string; met: boolean; noData: boolean; label: string }) {
  const f = gaugeFill(value, threshold, op);
  return (
    <svg width={72} height={12} role="img" aria-label={label} className="shrink-0">
      <rect x={0} y={2} width={72} height={8} rx={4} fill="var(--c-surface-2)" stroke="var(--c-line)" />
      {!noData && <rect x={0} y={2} width={Math.max(2, f * 72)} height={8} rx={4} fill={met ? "var(--c-bad)" : "var(--c-teal)"} opacity={met ? 0.85 : 0.6} />}
      <line x1={36} x2={36} y1={0} y2={12} stroke="var(--c-fg)" strokeWidth={1.5} />
    </svg>
  );
}

/** One rule: what it says, each condition against its threshold now, and whether it fires. */
export function RuleTile({ rule, states, firing, incomplete, lastFiredAt, unitOf, selected, onSelect }: {
  rule: Criterion;
  states?: ConditionState[];
  firing?: boolean;
  incomplete?: boolean;
  /** undefined: not known; null: never fired. */
  lastFiredAt?: string | null;
  unitOf: (kind: string) => string;
  selected?: boolean;
  onSelect?: () => void;
}) {
  const t = useFT();
  const met = states?.filter((s) => s.met).length ?? 0;
  const state = !rule.enabled ? "off" : !states ? "unknown" : firing ? "firing" : incomplete ? "incomplete" : "quiet";
  const body = (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <span className={clsx("size-2.5 shrink-0 rounded-full", state === "firing" ? "bg-bad" : state === "incomplete" ? "bg-warn" : state === "quiet" ? "bg-ok" : "bg-fg-subtle")} aria-hidden />
        {onSelect ? (
          <button type="button" aria-pressed={selected} onClick={onSelect} className="min-w-0 flex-1 truncate text-start font-medium text-fg after:absolute after:inset-0 after:rounded-lg focus-visible:outline-none">
            {rule.display_name}
          </button>
        ) : (
          <span className="min-w-0 flex-1 truncate font-medium text-fg">{rule.display_name}</span>
        )}
        <Badge tone={SEV_TONE[rule.severity]}>{t(`sev_${rule.severity}`)}</Badge>
        <Badge tone={state === "firing" ? "bad" : state === "incomplete" ? "warn" : state === "quiet" ? "ok" : "neutral"}>{t(`state_${state}`)}</Badge>
      </div>
      <ul className="mt-2 flex flex-col gap-1">
        {rule.conditions.map((c, i) => {
          const s = states?.[i];
          return (
            <li key={i} className="flex min-w-0 items-center gap-2 text-xs">
              {s ? (
                <Gauge value={s.value} threshold={c.value} op={c.op} met={s.met} noData={s.no_data || !!s.error} label={t("gaugeLabel", { value: s.value === null ? "—" : num(s.value, 2), op: opText(c.op), v: num(c.value, 3) })} />
              ) : null}
              <span className="min-w-0 flex-1 truncate text-fg-muted" title={`${inputText(t, c)} ${measureText(t, c, unitOf(c.input.kind))}`}>
                <span className="text-fg">{inputText(t, c)}</span> {measureText(t, c, unitOf(c.input.kind))}
              </span>
              {s && (
                <span className={clsx("shrink-0 rounded px-1.5 py-0.5 font-medium", s.error || s.no_data ? "bg-surface-2 text-fg-muted" : s.met ? "bg-bad-soft text-bad" : "bg-ok-soft text-ok")}>
                  {s.error || s.no_data ? t("noData") : s.met ? t("met") : t("notMet")}
                </span>
              )}
            </li>
          );
        })}
      </ul>
      <p className="mt-2 text-xs text-fg-muted">
        {rule.conditions.length > 1 ? `${combinerText(t, rule)} · ` : ""}
        {states ? t("metOfNeeded", { met, need: needed(rule), n: rule.conditions.length }) : t("conditionsN", { n: rule.conditions.length })}
        {rule.hold_h > 0 ? ` · ${t("holdFor", { h: hoursText(t, rule.hold_h) })}` : ""}
        {lastFiredAt !== undefined ? ` · ${lastFiredAt ? t("lastFired", { at: shortInZone(lastFiredAt) }) : t("neverFired")}` : ""}
      </p>
    </>
  );
  return (
    <div
      className={clsx(
        "relative min-w-0 rounded-lg border bg-surface p-[min(0.75rem,var(--d-pad))]",
        state === "firing" ? "border-bad/60" : "border-line",
        selected && "ring-2 ring-accent",
        onSelect && "hover:border-accent has-[button:focus-visible]:outline-2 has-[button:focus-visible]:outline-accent",
      )}
    >
      {body}
    </div>
  );
}
