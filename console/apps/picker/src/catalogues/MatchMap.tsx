/** Two catalogues' epicentres around the summit: one side as circles, the other as squares, matched pairs joined. */
import { formatNumber, useT } from "@openkaldera/app-sdk";
import { pickerMessages } from "../messages";
import { formatMagnitude, localTime } from "../shared/util";
import { centreOf, mapHalfWidth, pairedKeys, scaleBarKm, toKm, type DrawPoint, type Drawing } from "./matchData";

const S = 400;
const PAD = 12;

const radius = (m: number | null) => Math.min(9, Math.max(2.5, 2.5 + 1.3 * (m ?? 0)));

export function MatchMap({ drawing, summit, tz, leftLabel, rightLabel, label }: {
  drawing: Drawing;
  tz: string;
  summit: { latitude: number; longitude: number } | null;
  leftLabel: string;
  rightLabel: string;
  label: string;
}) {
  const t = useT(pickerMessages);
  const all = [...drawing.left, ...drawing.right];
  const origin = summit ?? centreOf(all);
  const unlocated = all.filter((p) => p.lat == null || p.lon == null).length;
  if (!origin) return <p className="p-[min(1rem,var(--d-pad))] text-sm text-fg-muted">{t("extMapNoLocations")}</p>;
  const half = mapHalfWidth(origin, all);
  const k = (S / 2 - PAD) / half;
  const at = (p: DrawPoint) => {
    if (p.lat == null || p.lon == null) return null;
    const { x, y } = toKm(origin, p.lat, p.lon);
    return { x: S / 2 + x * k, y: S / 2 - y * k };
  };
  const bar = scaleBarKm(half);
  const rings = Array.from({ length: Math.floor(half / bar) }, (_, i) => (i + 1) * bar);
  const leftAt = new Map(drawing.left.map((p) => [p.key, at(p)]));
  const rightAt = new Map(drawing.right.map((p) => [p.key, at(p)]));
  const paired = pairedKeys(drawing);
  const tip = (side: string, p: DrawPoint) => `${side}: ${localTime(p.time, tz)} · ${p.magnitudeType || "M"} ${formatMagnitude(p.magnitude)}`;
  return (
    <figure className="flex flex-col gap-2">
      <div className="relative">
        <svg role="img" aria-label={label} viewBox={`0 0 ${S} ${S}`} className="block h-auto w-full rounded-md bg-surface-2">
          <g className="stroke-line" fill="none">
            {rings.map((r) => (
              <circle key={r} cx={S / 2} cy={S / 2} r={r * k} strokeDasharray="3 4" />
            ))}
            <line x1={S / 2} x2={S / 2} y1={PAD} y2={S - PAD} />
            <line x1={PAD} x2={S - PAD} y1={S / 2} y2={S / 2} />
          </g>
          <g className="stroke-fg-muted" strokeWidth={1.2}>
            {drawing.pairs.map((p) => {
              const a = leftAt.get(p.left);
              const b = rightAt.get(p.right);
              return a && b ? <line key={`${p.left}-${p.right}`} x1={a.x} y1={a.y} x2={b.x} y2={b.y} /> : null;
            })}
          </g>
          <g className="stroke-teal" strokeWidth={1.5}>
            {drawing.right.map((p) => {
              const xy = rightAt.get(p.key);
              if (!xy) return null;
              const r = radius(p.magnitude);
              return (
                <rect key={p.key} x={xy.x - r} y={xy.y - r} width={2 * r} height={2 * r} className={paired.right.has(p.key) ? "fill-teal/40" : "fill-none"}>
                  <title>{tip(rightLabel, p)}</title>
                </rect>
              );
            })}
          </g>
          <g className="stroke-accent" strokeWidth={1.5}>
            {drawing.left.map((p) => {
              const xy = leftAt.get(p.key);
              if (!xy) return null;
              return (
                <circle key={p.key} cx={xy.x} cy={xy.y} r={radius(p.magnitude)} className={paired.left.has(p.key) ? "fill-accent/70" : "fill-none"}>
                  <title>{tip(leftLabel, p)}</title>
                </circle>
              );
            })}
          </g>
          {summit && <path d={`M ${S / 2} ${S / 2 - 8} l 7 12 h -14 z`} className="fill-fg stroke-surface" strokeWidth={1.5} />}
          <g className="stroke-fg" strokeWidth={2}>
            <line x1={PAD + 4} x2={PAD + 4 + bar * k} y1={S - PAD - 4} y2={S - PAD - 4} />
            <line x1={PAD + 4} x2={PAD + 4} y1={S - PAD - 9} y2={S - PAD + 1} />
            <line x1={PAD + 4 + bar * k} x2={PAD + 4 + bar * k} y1={S - PAD - 9} y2={S - PAD + 1} />
          </g>
        </svg>
        <span aria-hidden className="pointer-events-none absolute start-4 bottom-6 text-xs font-medium tabular-nums text-fg">{t("extKm", { n: formatNumber(bar) })}</span>
        <span aria-hidden className="pointer-events-none absolute end-2 top-1 text-xs font-semibold text-fg-muted">N ↑</span>
      </div>
      <figcaption className="flex flex-wrap items-center gap-x-[var(--d-gap)] gap-y-1 text-xs text-fg-muted">
        <span className="inline-flex items-center gap-1.5">
          <svg aria-hidden viewBox="0 0 12 12" className="size-3"><circle cx={6} cy={6} r={4.5} className="fill-accent/70 stroke-accent" strokeWidth={1.5} /></svg>
          {t("extLegendSide", { name: leftLabel, count: drawing.left.length })}
        </span>
        <span className="inline-flex items-center gap-1.5">
          <svg aria-hidden viewBox="0 0 12 12" className="size-3"><rect x={1.5} y={1.5} width={9} height={9} className="fill-teal/40 stroke-teal" strokeWidth={1.5} /></svg>
          {t("extLegendSide", { name: rightLabel, count: drawing.right.length })}
        </span>
        <span className="inline-flex items-center gap-1.5">
          <svg aria-hidden viewBox="0 0 16 12" className="h-3 w-4"><line x1={1} y1={6} x2={15} y2={6} className="stroke-fg-muted" strokeWidth={1.5} /></svg>
          {t("extLegendPair", { count: drawing.pairs.length })}
        </span>
        <span className="inline-flex items-center gap-1.5">
          <svg aria-hidden viewBox="0 0 12 12" className="size-3"><circle cx={6} cy={6} r={4.5} className="fill-none stroke-fg-muted" strokeWidth={1.5} /></svg>
          {t("extLegendUnmatched")}
        </span>
        {summit && (
          <span className="inline-flex items-center gap-1.5">
            <svg aria-hidden viewBox="0 0 12 12" className="size-3"><path d="M 6 1 l 5 9 h -10 z" className="fill-fg" /></svg>
            {t("extLegendSummit")}
          </span>
        )}
        {unlocated > 0 && <span>{t("extUnlocated", { count: unlocated })}</span>}
      </figcaption>
    </figure>
  );
}
