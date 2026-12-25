import { formatDateTime } from "@openkaldera/i18n";
import { useStorageText } from "./text";

type Day = { day: string; bytes: number };

const dayLabel = (day: string) => formatDateTime(`${day}T00:00:00Z`, { day: "numeric", month: "short", timeZone: "UTC" });

/** Bytes added per day as bars; each bar has its own tooltip. `compact` drops the axis labels for a tile. */
export function ByteBars({ label, days, height = 96, compact = false, tone = "accent" }: { label: string; days: Day[]; height?: number; compact?: boolean; tone?: "accent" | "warn" | "bad" }) {
  const x = useStorageText();
  const W = 600;
  const n = Math.max(1, days.length);
  const gap = compact ? 2 : 3;
  const bw = (W - gap * (n - 1)) / n;
  const max = Math.max(1, ...days.map((d) => d.bytes));
  const total = days.reduce((s, d) => s + d.bytes, 0);
  const busiest = days.reduce((a, b) => (b.bytes > a.bytes ? b : a), days[0] ?? { day: "", bytes: 0 });
  const name = total === 0 ? x.t("addedNone") : x.t("addedSummary", { label, total: x.bytes(total), days: n, busiest: dayLabel(busiest.day), most: x.bytes(busiest.bytes) });
  const fill = tone === "bad" ? "var(--c-bad)" : tone === "warn" ? "var(--c-warn)" : "var(--c-accent)";
  const ticks = days.filter((_, i) => i === 0 || i === n - 1 || i === Math.floor((n - 1) / 2));
  return (
    <figure className="w-full">
      <svg role="img" aria-label={name} viewBox={`0 0 ${W} ${height}`} preserveAspectRatio="none" className="block w-full" style={{ height }}>
        <line x1={0} x2={W} y1={height - 0.5} y2={height - 0.5} stroke="var(--c-line)" />
        {days.map((d, i) => {
          const h = d.bytes > 0 ? Math.max(2, ((height - 2) * d.bytes) / max) : 0;
          return (
            <rect key={d.day} x={i * (bw + gap)} y={height - 1 - h} width={bw} height={h} rx={1.5} fill={fill} opacity={i === n - 1 ? 0.45 : 0.85}>
              <title>{`${dayLabel(d.day)}: ${x.bytes(d.bytes)}`}</title>
            </rect>
          );
        })}
      </svg>
      {!compact && (
        <figcaption className="mt-1 flex justify-between text-xs text-fg-muted" aria-hidden>
          {ticks.map((d) => (
            <span key={d.day}>{dayLabel(d.day)}</span>
          ))}
        </figcaption>
      )}
    </figure>
  );
}
