import type { Tone } from "../primitives";

export type DonutSegment = { label: string; value: number; tone: Tone };

const TONE_STROKE: Record<Tone, string> = {
  ok: "stroke-ok",
  bad: "stroke-bad",
  warn: "stroke-warn",
  info: "stroke-info",
  neutral: "stroke-fg-subtle",
};

/** Share of a whole as a ring. The legend carries the numbers, so colour is never the only cue. */
export function Donut({
  label,
  segments,
  centre,
  centreLabel,
  size = 176,
}: {
  label: string;
  segments: DonutSegment[];
  centre: string;
  centreLabel: string;
  size?: number;
}) {
  const total = segments.reduce((s, x) => s + x.value, 0);
  const r = 70;
  const circ = 2 * Math.PI * r;
  let offset = 0;
  const summary = segments.map((s) => `${s.label} ${s.value}`).join(", ");
  return (
    <figure className="flex flex-col items-center gap-4">
      <div className="relative" style={{ width: size, height: size }}>
        <svg viewBox="0 0 180 180" width={size} height={size} role="img" aria-label={`${label}: ${summary}`}>
          <circle cx={90} cy={90} r={r} className="fill-none stroke-surface-2" strokeWidth={18} />
          {total > 0 &&
            segments.map((s) => {
              const len = (s.value / total) * circ;
              const el = (
                <circle
                  key={s.label}
                  cx={90}
                  cy={90}
                  r={r}
                  className={`fill-none ${TONE_STROKE[s.tone]}`}
                  strokeWidth={18}
                  strokeDasharray={`${Math.max(0, len - 2)} ${circ}`}
                  strokeDashoffset={-offset}
                  transform="rotate(-90 90 90)"
                />
              );
              offset += len;
              return el;
            })}
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center">
          <span className="text-3xl font-semibold tabular-nums text-fg">{centre}</span>
          <span className="text-xs text-fg-muted">{centreLabel}</span>
        </div>
      </div>
      <ul className="grid w-full gap-2 text-sm">
        {segments.map((s) => (
          <li key={s.label} className="flex items-center justify-between gap-3">
            <span className="flex items-center gap-2 text-fg">
              <span aria-hidden className={`size-2.5 rounded-full ${TONE_STROKE[s.tone].replace("stroke-", "bg-")}`} />
              {s.label}
            </span>
            <span className="tabular-nums text-fg-muted">{s.value}</span>
          </li>
        ))}
      </ul>
    </figure>
  );
}
