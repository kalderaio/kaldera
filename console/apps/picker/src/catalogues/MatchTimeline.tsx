/** Two catalogues on one time axis: one side above, the other below, matched pairs joined across it. */
import { useT } from "@openkaldera/app-sdk";
import { zoneLabel } from "@openkaldera/wavecharts";
import { pickerMessages } from "../messages";
import { localTime } from "../shared/util";
import { pairedKeys, timeExtent, type Drawing } from "./matchData";

const W = 1000;
const H = 80;
const MID = H / 2;
const TICKS = 5;

export function MatchTimeline({ drawing, tz, leftLabel, rightLabel, label }: { drawing: Drawing; tz: string; leftLabel: string; rightLabel: string; label: string }) {
  const t = useT(pickerMessages);
  const span = timeExtent(drawing);
  if (!span) return null;
  const x = (time: number) => ((time - span.start) / (span.end - span.start)) * W;
  const leftX = new Map(drawing.left.map((p) => [p.key, x(p.time)]));
  const rightX = new Map(drawing.right.map((p) => [p.key, x(p.time)]));
  const paired = pairedKeys(drawing);
  const ticks = Array.from({ length: TICKS }, (_, i) => span.start + ((span.end - span.start) * i) / (TICKS - 1));
  return (
    <figure className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2">
      <div aria-hidden className="flex h-20 flex-col justify-around text-end text-xs font-medium">
        <span className="inline-flex max-w-32 items-center justify-end gap-1.5 text-fg"><span className="truncate">{leftLabel}</span><span className="size-2 shrink-0 rounded-full bg-accent" /></span>
        <span className="inline-flex max-w-32 items-center justify-end gap-1.5 text-fg"><span className="truncate">{rightLabel}</span><span className="size-2 shrink-0 bg-teal" /></span>
      </div>
      <svg role="img" aria-label={label} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="block h-20 w-full rounded-md bg-surface-2">
        <line x1={0} x2={W} y1={MID} y2={MID} className="stroke-line" vectorEffect="non-scaling-stroke" />
        <g className="stroke-fg-muted" vectorEffect="non-scaling-stroke">
          {drawing.pairs.map((p) => {
            const a = leftX.get(p.left);
            const b = rightX.get(p.right);
            return a != null && b != null ? <line key={`${p.left}-${p.right}`} x1={a} y1={MID - 8} x2={b} y2={MID + 8} vectorEffect="non-scaling-stroke" /> : null;
          })}
        </g>
        {drawing.left.map((p) => (
          <line key={p.key} x1={leftX.get(p.key)} x2={leftX.get(p.key)} y1={6} y2={MID - 8} strokeWidth={2} vectorEffect="non-scaling-stroke" className={paired.left.has(p.key) ? "stroke-accent" : "stroke-accent/45"} />
        ))}
        {drawing.right.map((p) => (
          <line key={p.key} x1={rightX.get(p.key)} x2={rightX.get(p.key)} y1={MID + 8} y2={H - 6} strokeWidth={2} vectorEffect="non-scaling-stroke" className={paired.right.has(p.key) ? "stroke-teal" : "stroke-teal/45"} />
        ))}
      </svg>
      <span />
      <figcaption className="mt-1 flex justify-between gap-2 text-xs tabular-nums text-fg-muted">
        {ticks.map((tick, i) => (
          <span key={i} className={i > 0 && i < TICKS - 1 ? "hidden sm:inline" : undefined}>{localTime(tick, tz).slice(0, 16)}</span>
        ))}
        <span className="sr-only">{t("extTimeZone", { zone: zoneLabel(tz) })}</span>
      </figcaption>
    </figure>
  );
}
