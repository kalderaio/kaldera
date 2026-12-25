import { formatDateTime } from "@openkaldera/i18n";
import { fmt, useCamerasT } from "../text";

const dayLabel = (day: string) => formatDateTime(`${day}T00:00:00Z`, { day: "numeric", month: "short", timeZone: "UTC" });

export function DayBytes({ days, height = 120 }: { days: { day: string; bytes: number }[]; height?: number }) {
  const t = useCamerasT();
  const W = 600;
  const n = Math.max(1, days.length);
  const gap = 3;
  const bw = (W - gap * (n - 1)) / n;
  const max = Math.max(1, ...days.map((d) => d.bytes));
  const total = days.reduce((s, d) => s + d.bytes, 0);
  const busiest = days.reduce((a, b) => (b.bytes > a.bytes ? b : a), days[0] ?? { day: "", bytes: 0 });
  const name = total === 0 ? t("addedNone") : t("addedSummary", { total: fmt.bytes(total), days: n, busiest: dayLabel(busiest.day), most: fmt.bytes(busiest.bytes) });
  const ticks = days.filter((_, i) => i === 0 || i === n - 1 || i === Math.floor((n - 1) / 2));
  return (
    <figure className="w-full">
      <svg role="img" aria-label={name} viewBox={`0 0 ${W} ${height}`} preserveAspectRatio="none" className="block w-full" style={{ height }}>
        <line x1={0} x2={W} y1={height - 0.5} y2={height - 0.5} stroke="var(--c-line)" />
        {days.map((d, i) => {
          const h = d.bytes > 0 ? Math.max(2, ((height - 2) * d.bytes) / max) : 0;
          // Today is not finished, so it is drawn lighter.
          return (
            <rect key={d.day} x={i * (bw + gap)} y={height - 1 - h} width={bw} height={h} rx={1.5} fill="var(--c-accent)" opacity={i === n - 1 ? 0.45 : 0.85}>
              <title>{`${dayLabel(d.day)}: ${fmt.bytes(d.bytes)}`}</title>
            </rect>
          );
        })}
      </svg>
      <figcaption className="mt-1 flex justify-between text-xs text-fg-muted" aria-hidden>
        {ticks.map((d) => (
          <span key={d.day}>{dayLabel(d.day)}</span>
        ))}
      </figcaption>
    </figure>
  );
}
