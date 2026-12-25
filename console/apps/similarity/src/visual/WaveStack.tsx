import type { Waveforms } from "../api/schemas";
import { formatNumber } from "@openkaldera/app-sdk";
import { short, useST, useWidth } from "../shared/frame";

const STACK = 40;
const LEFT = 128;

function path(xs: number[], w: number, mid: number, amp: number): string {
  const n = xs.length;
  if (n < 2) return "";
  // At most ~2 points per pixel: a min/max envelope keeps the peaks.
  const step = Math.max(1, Math.floor(n / (w * 2)));
  let d = "";
  for (let i = 0; i < n; i += step) {
    let lo = xs[i]!;
    let hi = xs[i]!;
    for (let j = i; j < Math.min(n, i + step); j++) {
      lo = Math.min(lo, xs[j]!);
      hi = Math.max(hi, xs[j]!);
    }
    const x = ((i + step / 2) / n) * w;
    d += `${d ? "L" : "M"}${x.toFixed(1)},${(mid - hi * amp).toFixed(1)}`;
    if (step > 1) d += `L${x.toFixed(1)},${(mid - lo * amp).toFixed(1)}`;
  }
  return d;
}

/** One station's member windows aligned on the master, each at unit peak, under their linear stack. */
export function WaveStack({ data, station }: { data: Waveforms; station: string }) {
  const t = useST();
  const [ref, width] = useWidth<HTMLDivElement>(560);
  const st = data.stations.find((s) => s.station === station) ?? data.stations[0];
  if (!st) return <p className="text-sm text-fg-muted">{t("noWaveforms")}</p>;
  const w = Math.max(160, width - LEFT);
  const n = st.stack.length;
  const dur = n / st.rate;
  const phaseX = (data.pre_s / dur) * w;
  // Few members get taller lanes, so a small family still reads as waveforms.
  const LANE = Math.max(20, Math.min(36, Math.floor(180 / Math.max(1, st.members.length))));
  const h = STACK + 8 + st.members.length * LANE + 18;
  const ticks = Array.from({ length: Math.floor(dur) + 1 }, (_, i) => i - Math.floor(data.pre_s)).filter((s) => s >= -data.pre_s && s <= dur - data.pre_s);
  return (
    <div ref={ref} className="min-w-0">
      <svg width={width} height={h} role="img" aria-label={t("waveStackLabel", { station: st.station, n: st.members.length, phase: data.phase })} className="block">
        <g transform={`translate(${LEFT},0)`}>
          <line x1={phaseX} x2={phaseX} y1={0} y2={h - 18} stroke="var(--c-bad)" strokeDasharray="3 3" />
          <path d={path(st.stack, w, STACK / 2 + 2, STACK / 2 - 2)} fill="none" stroke="var(--c-accent)" strokeWidth={1.6} />
          {st.members.map((m, i) => {
            const mid = STACK + 8 + i * LANE + LANE / 2;
            return <path key={m.event} d={path(m.samples, w, mid, LANE / 2 - 1)} fill="none" stroke={m.event === data.master ? "var(--c-fg)" : "var(--c-fg-muted)"} strokeWidth={m.event === data.master ? 1.1 : 0.8} />;
          })}
          {ticks.map((s) => {
            const x = ((s + data.pre_s) / dur) * w;
            return (
              <text key={s} x={x} y={h - 4} fontSize={12} textAnchor={x > w - 24 ? "end" : "middle"} fill="var(--c-fg-muted)">
                {s === 0 ? data.phase : `${s > 0 ? "+" : ""}${s} s`}
              </text>
            );
          })}
        </g>
        <text x={0} y={STACK / 2 + 6} fontSize={12} fontWeight={600} fill="var(--c-accent)">
          {t("stackLabel", { n: st.members.length })}
        </text>
        {st.members.map((m, i) => (
          <text key={m.event} x={0} y={STACK + 8 + i * LANE + LANE / 2 + 4} fontSize={12} fill={m.event === data.master ? "var(--c-fg)" : "var(--c-fg-muted)"}>
            {`${m.time ? short(m.time) : m.event} ${m.event === data.master ? "★" : m.cc === null ? "—" : formatNumber(m.cc, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`}
          </text>
        ))}
      </svg>
    </div>
  );
}
