import { format, formatDateTime, formatNumber } from "@openkaldera/i18n";
import { uiMessages } from "../messages";

export type SummaryTone = "ok" | "info" | "warn" | "bad" | "muted";
const FILL: Record<SummaryTone, string> = {
  ok: "var(--c-ok)",
  info: "var(--c-accent)",
  warn: "var(--c-warn)",
  bad: "var(--c-bad)",
  muted: "var(--c-fg-subtle, var(--c-fg-muted))",
};

/** Local calendar day (YYYY-MM-DD) of a time. */
function dayKey(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/**
 * Counts per local day over the last `days` days ending today, oldest first, with every day present (a quiet
 * day is a zero, not a missing bar). Times outside the window are ignored.
 */
export function dailyCounts(times: (string | number)[], days: number, now: number): { day: string; start: number; count: number }[] {
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  const out = Array.from({ length: days }, (_, i) => {
    const d = new Date(today);
    d.setDate(d.getDate() - (days - 1 - i));
    return { day: dayKey(d.getTime()), start: d.getTime(), count: 0 };
  });
  const index = new Map(out.map((b, i) => [b.day, i]));
  for (const t of times) {
    const ms = typeof t === "number" ? t : Date.parse(t);
    if (Number.isNaN(ms) || ms > now) continue;
    const i = index.get(dayKey(ms));
    if (i !== undefined) out[i]!.count++;
  }
  return out;
}

/** Counts per key, largest first (ties by key). */
export function tally<T>(items: T[], key: (x: T) => string): { key: string; count: number }[] {
  const m = new Map<string, number>();
  for (const x of items) m.set(key(x), (m.get(key(x)) ?? 0) + 1);
  return [...m].map(([k, count]) => ({ key: k, count })).sort((a, b) => b.count - a.count || a.key.localeCompare(b.key));
}

/**
 * Parts of a whole as one bar. The legend carries words and counts in the bar's order, so colour is never the only
 * key; the bar is one image named by a sentence.
 */
export function ProportionBar({ label, items }: { label: string; items: { key: string; label: string; count: number; tone: SummaryTone }[] }) {
  const total = items.reduce((s, x) => s + x.count, 0);
  const parts = items.filter((x) => x.count > 0);
  const pct = (n: number) => (total ? (100 * n) / total : 0);
  const name = format(uiMessages, "proportionSummary", {
    label,
    total,
    parts: parts.map((p) => format(uiMessages, "proportionPart", { label: p.label, count: p.count, pct: formatNumber(pct(p.count), { maximumFractionDigits: 0 }) })).join(", "),
  });
  return (
    <div className="flex flex-col gap-2">
      <div role="img" aria-label={name} className="flex h-4 w-full gap-0.5 overflow-hidden rounded-md bg-surface-2">
        {parts.map((p) => (
          <span key={p.key} title={`${p.label}: ${p.count}`} className="h-full first:rounded-s-md last:rounded-e-md" style={{ width: `${pct(p.count)}%`, background: FILL[p.tone], minWidth: 4 }} />
        ))}
      </div>
      <ul aria-hidden className="flex flex-wrap gap-x-5 gap-y-1 text-sm">
        {items.map((p) => (
          <li key={p.key} className="flex items-center gap-1.5">
            <span className="inline-block size-2.5 rounded-sm" style={{ background: FILL[p.tone] }} />
            <span className="text-fg">{p.label}</span>
            <span className="tabular-nums text-fg-muted">
              {formatNumber(p.count)}
              {total ? ` · ${formatNumber(pct(p.count), { maximumFractionDigits: 0 })}%` : ""}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Ranked counts as horizontal bars (asset kinds, the most active people). A list, so it reads as text. */
export function BarList({ label, items, max: limit = 8 }: { label: string; items: { key: string; label: string; count: number }[]; max?: number }) {
  const shown = items.slice(0, limit);
  const top = Math.max(1, ...shown.map((x) => x.count));
  return (
    <ul aria-label={label} className="flex flex-col gap-1.5 text-sm">
      {shown.map((x) => (
        <li key={x.key} className="grid grid-cols-[minmax(0,1fr)_minmax(3rem,1fr)_2rem] items-center gap-2">
          <span className="truncate text-fg" title={x.label}>
            {x.label}
          </span>
          <span aria-hidden className="h-2 rounded-sm bg-accent/80" style={{ width: `${(100 * x.count) / top}%`, minWidth: 2 }} />
          <span className="text-end tabular-nums text-fg-muted">{formatNumber(x.count)}</span>
        </li>
      ))}
    </ul>
  );
}

/**
 * Activity per day as columns. The image is named by a sentence, and the counts are also a table for screen readers.
 */
export function DailyBars({ label, days, height = 72 }: { label: string; days: { day: string; start: number; count: number }[]; height?: number }) {
  const W = 560;
  const n = Math.max(1, days.length);
  const gap = 3;
  const bw = (W - gap * (n - 1)) / n;
  const max = Math.max(1, ...days.map((d) => d.count));
  const total = days.reduce((s, d) => s + d.count, 0);
  const busiest = days.reduce((a, b) => (b.count > a.count ? b : a), days[0] ?? { day: "", start: 0, count: 0 });
  const dayLabel = (ms: number) => formatDateTime(new Date(ms), { day: "numeric", month: "short" });
  const name =
    total === 0
      ? format(uiMessages, "dailyNone", { label, days: n })
      : format(uiMessages, "dailySummary", { label, total, days: n, busiest: dayLabel(busiest.start), most: busiest.count });
  const ticks = days.filter((_, i) => i === 0 || i === n - 1 || i === Math.floor((n - 1) / 2));
  return (
    <figure className="m-0">
      <svg role="img" aria-label={name} viewBox={`0 0 ${W} ${height + 18}`} preserveAspectRatio="none" className="block h-auto w-full">
        <line x1={0} x2={W} y1={height + 0.5} y2={height + 0.5} stroke="var(--c-line)" />
        {days.map((d, i) => {
          const h = d.count === 0 ? 0 : Math.max(2, (d.count / max) * (height - 4));
          return (
            <rect key={d.day} x={i * (bw + gap)} y={height - h} width={bw} height={h} rx={1.5} fill="var(--c-accent)" opacity={i === n - 1 ? 1 : 0.75}>
              <title>{`${dayLabel(d.start)}: ${d.count}`}</title>
            </rect>
          );
        })}
        {ticks.map((d) => {
          const i = days.indexOf(d);
          const x = i * (bw + gap) + bw / 2;
          return (
            <text key={d.day} x={x} y={height + 14} textAnchor={i === 0 ? "start" : i === n - 1 ? "end" : "middle"} className="fill-fg-muted" style={{ fontSize: 12 }}>
              {dayLabel(d.start)}
            </text>
          );
        })}
        <text x={W} y={10} textAnchor="end" className="fill-fg-subtle" style={{ fontSize: 12 }}>
          {formatNumber(max)}
        </text>
      </svg>
      <table className="sr-only">
        <caption>{label}</caption>
        <tbody>
          {days.map((d) => (
            <tr key={d.day}>
              <th scope="row">{dayLabel(d.start)}</th>
              <td>{d.count}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </figure>
  );
}
