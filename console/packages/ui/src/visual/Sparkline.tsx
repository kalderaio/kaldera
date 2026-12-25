import { format, formatNumber } from "@openkaldera/i18n";
import { uiMessages } from "../messages";

/** Polyline segments over values; null breaks the line. */
export function sparkPath(values: (number | null)[], width: number, height: number, pad = 2): { d: string; min: number; max: number } | null {
  const nums = values.filter((v): v is number => v !== null && Number.isFinite(v));
  if (nums.length === 0) return null;
  const min = Math.min(...nums);
  const max = Math.max(...nums);
  // A flat series sits mid-height, so a steady rate reads as a line, not as the baseline.
  const flat = max === min;
  const span = max - min || 1;
  const step = values.length > 1 ? (width - 2 * pad) / (values.length - 1) : 0;
  let d = "";
  let pen = false;
  values.forEach((v, i) => {
    if (v === null || !Number.isFinite(v)) {
      pen = false;
      return;
    }
    const x = pad + i * step;
    const y = flat ? height / 2 : height - pad - ((v - min) / span) * (height - 2 * pad);
    d += `${pen ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`;
    pen = true;
  });
  return { d, min, max };
}

/** The last drawn point, for the end dot. */
function lastPoint(values: (number | null)[], width: number, height: number, pad = 2): [number, number] | null {
  const p = sparkPath(values, width, height, pad);
  const m = p && /([\d.]+),([\d.]+)$/.exec(p.d);
  return m ? [Number(m[1]), Number(m[2])] : null;
}

/** A small trend line: an image named by a sentence ("Uploads per second: latest 12, range 9 to 14."). */
export function Sparkline({
  values,
  label,
  width = 140,
  height = 32,
  tone = "accent",
  formatValue = (v: number) => formatNumber(v, { maximumFractionDigits: 1 }),
}: {
  values: (number | null)[];
  label: string;
  width?: number;
  height?: number;
  tone?: "accent" | "warn" | "bad" | "muted";
  formatValue?: (v: number) => string;
}) {
  const p = sparkPath(values, width, height);
  const latest = [...values].reverse().find((v): v is number => v !== null);
  const name = p && latest !== undefined ? format(uiMessages, "sparklineSummary", { label, latest: formatValue(latest), min: formatValue(p.min), max: formatValue(p.max) }) : `${label}: ${format(uiMessages, "sparklineEmpty")}`;
  const stroke = { accent: "var(--c-accent)", warn: "var(--c-warn)", bad: "var(--c-bad)", muted: "var(--c-fg-muted)" }[tone];
  return (
    <svg role="img" aria-label={name} width={width} height={height} viewBox={`0 0 ${width} ${height}`} className="block h-auto max-w-full overflow-visible">
      <line x1={0} x2={width} y1={height - 1} y2={height - 1} stroke="var(--c-line)" strokeWidth={1} />
      {p && <path d={p.d} fill="none" stroke={stroke} strokeWidth={1.75} strokeLinejoin="round" strokeLinecap="round" />}
      {(() => {
        const e = lastPoint(values, width, height);
        return e ? <circle cx={e[0]} cy={e[1]} r={2.5} fill={stroke} /> : null;
      })()}
    </svg>
  );
}
