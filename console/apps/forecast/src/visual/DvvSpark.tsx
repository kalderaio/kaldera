import type { DvvSeries } from "../api/schemas";
import { dayText, num, sec, useFT, useWidth } from "../shared/frame";
import { bandPath, linePath, yScale } from "./TimeLanes";

/** The combined dv/v with its error band, and coherence as bars beneath, over the series' days. */
export function DvvSpark({ s }: { s: DvvSeries }) {
  const t = useFT();
  const [ref, width] = useWidth<HTMLDivElement>(320);
  const W = Math.max(200, width);
  const H = 64;
  const C = 22;
  const ts = s.t.map(sec);
  const t0 = ts[0] ?? 0;
  const t1 = ts.at(-1) ?? t0 + 1;
  const x = (v: number) => 2 + ((v - t0) / Math.max(t1 - t0, 1)) * (W - 4);
  const lo = s.dvv.map((v, i) => v - (s.err[i] ?? 0));
  const hi = s.dvv.map((v, i) => v + (s.err[i] ?? 0));
  const { y } = yScale([...lo, ...hi, 0], H, { pad: 4 });
  const last = s.dvv.length - 1;
  const bw = Math.max(1, (W - 4) / Math.max(ts.length, 1) - 1);
  return (
    <div ref={ref} className="flex min-w-0 flex-col gap-1">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <span className="type-figure text-2xl text-fg">{num(s.dvv[last], 3)} %</span>
        <span className="text-xs text-fg-muted">{t("dvvLatest", { day: dayText(s.t[last]), cc: num(s.cc[last], 2), err: num(s.err[last], 3) })}</span>
      </div>
      <svg width={W} height={H + C + 4} role="img" aria-label={t("dvvSparkLabel", { n: ts.length, first: dayText(s.t[0]), last: dayText(s.t[last]), v: num(s.dvv[last], 3), cc: num(s.cc[last], 2) })} className="block">
        <line x1={0} x2={W} y1={y(0)} y2={y(0)} stroke="var(--c-line)" strokeDasharray="3 3" />
        <path d={bandPath(ts, lo, hi, x, y)} fill="var(--c-accent)" opacity={0.15} />
        <path d={linePath(ts, s.dvv, x, y)} fill="none" stroke="var(--c-accent)" strokeWidth={1.75} />
        {ts.map((v, i) => (
          <rect key={i} x={x(v) - bw / 2} y={H + 4 + C * (1 - Math.max(0, Math.min(1, s.cc[i] ?? 0)))} width={bw} height={C * Math.max(0, Math.min(1, s.cc[i] ?? 0))} fill="var(--c-teal)" opacity={0.55} />
        ))}
      </svg>
      <p className="text-xs text-fg-muted">{t("dvvSparkKey", { stack: s.stack_days })}</p>
    </div>
  );
}
