import { format, formatNumber } from "@openkaldera/i18n";
import { uiMessages } from "../messages";
import type { Freshness } from "../freshness";
import { FRESHNESS_COLOR } from "./status";

/** A measured condition in words (a battery, a mass position): OK, warning, fault, or no report. */
export function conditionLabel(state: Freshness): string {
  return format(uiMessages, ({ ok: "condOk", late: "condWarning", stopped: "condFault", unknown: "condUnknown" } as const)[state]);
}

/** Fill fraction for a 12 V lead-acid battery, clamped to [0, 1]. */
export function batteryLevel(volts: number, empty = 11.0, full = 13.0): number {
  return Math.max(0, Math.min(1, (volts - empty) / (full - empty)));
}

/**
 * A battery mark with its voltage: the fill shows the charge, the colour and shape follow the state (a fault
 * adds a cross, a warning a diagonal), and the name says it in words ("Battery 11.4 V, Fault").
 */
export function BatteryGlyph({ volts, state, showValue = true }: { volts: number | null; state: Freshness; showValue?: boolean }) {
  const c = FRESHNESS_COLOR[state];
  const level = volts === null ? 0 : batteryLevel(volts);
  const value = volts === null ? "—" : `${formatNumber(volts, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} V`;
  const name = format(uiMessages, "batteryLabel", { value, state: conditionLabel(state) });
  return (
    <span role="img" aria-label={name} title={name} className="inline-flex items-center gap-1 tabular-nums">
      <svg aria-hidden width={22} height={12} viewBox="0 0 22 12" className="shrink-0">
        <rect x={0.75} y={0.75} width={18} height={10.5} rx={2} fill="none" stroke={c} strokeWidth={1.5} strokeDasharray={state === "unknown" ? "2 1.5" : undefined} />
        <rect x={19.5} y={3.5} width={2} height={5} rx={0.75} fill={c} />
        {volts !== null && <rect x={2.5} y={2.5} width={Math.max(0.5, 14.5 * level)} height={7} rx={1} fill={c} opacity={state === "stopped" ? 0.35 : 0.85} />}
        {state === "stopped" && <path d="M6.5 3 L12.5 9 M12.5 3 L6.5 9" stroke={c} strokeWidth={1.8} strokeLinecap="round" />}
        {state === "late" && <path d="M5 9.5 L14 2.5" stroke="var(--c-surface)" strokeWidth={1.4} strokeLinecap="round" />}
      </svg>
      {showValue && <span aria-hidden className="text-xs text-fg-muted">{value}</span>}
    </span>
  );
}

/**
 * Seismometer mass positions as bars from −100% to +100% of full range. With QC's limit (`warnPct`) the band
 * inside it is shaded; without it the bars only show positions, since the console has no limit of its own.
 */
export function MassPositionBars({ items, warnPct = null }: { items: { component: string; pct: number; state: Freshness | null }[]; warnPct?: number | null }) {
  const W = 240;
  const x = (pct: number) => ((Math.max(-100, Math.min(100, pct)) + 100) / 200) * W;
  return (
    <ul className="flex flex-col gap-2">
      {items.map((m) => {
        const value = formatNumber(m.pct, { maximumFractionDigits: 1, signDisplay: "exceptZero" });
        const name = m.state ? format(uiMessages, "massLabel", { component: m.component, value, state: conditionLabel(m.state) }) : format(uiMessages, "massLabelPlain", { component: m.component, value });
        const c = m.state ? FRESHNESS_COLOR[m.state] : "var(--c-accent)";
        const off = m.state === "late" || m.state === "stopped";
        return (
          <li key={m.component} className="grid grid-cols-[1.5rem_minmax(0,1fr)_3.5rem] items-center gap-2 text-xs">
            <span aria-hidden className="font-mono font-semibold text-fg">{m.component}</span>
            <svg role="img" aria-label={name} viewBox={`0 0 ${W} 16`} preserveAspectRatio="none" className="block h-4 w-full max-w-60">
              <title>{name}</title>
              <rect x={0} y={4} width={W} height={8} rx={2} fill="var(--c-surface-2)" stroke="var(--c-line)" />
              {warnPct !== null && (
                <>
                  <rect x={x(-warnPct)} y={4} width={x(warnPct) - x(-warnPct)} height={8} fill="var(--c-ok)" opacity={0.18} />
                  <line x1={x(-warnPct)} x2={x(-warnPct)} y1={2} y2={14} stroke="var(--c-fg-subtle)" strokeWidth={1} strokeDasharray="2 2" />
                  <line x1={x(warnPct)} x2={x(warnPct)} y1={2} y2={14} stroke="var(--c-fg-subtle)" strokeWidth={1} strokeDasharray="2 2" />
                </>
              )}
              <rect x={Math.min(x(0), x(m.pct))} y={5} width={Math.max(1.5, Math.abs(x(m.pct) - x(0)))} height={6} rx={1} fill={c} />
              <line x1={x(0)} x2={x(0)} y1={1} y2={15} stroke="var(--c-fg)" strokeWidth={1.5} />
            </svg>
            <span aria-hidden className={`text-end tabular-nums ${off ? "font-semibold text-warn" : "text-fg-muted"}`}>
              {value}%
            </span>
          </li>
        );
      })}
    </ul>
  );
}
