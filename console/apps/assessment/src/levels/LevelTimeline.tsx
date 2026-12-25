/**
 * The alert level through time as one band coloured by the level in force, hatched before the first recorded level.
 * The changes are also listed in text for screen readers.
 */
import { useLocale, useT } from "@openkaldera/app-sdk";
import type { LevelChange } from "../api/schemas";
import { assessmentMessages } from "../messages";
import { useWidth } from "../shared/chart";
import { formatDate } from "../shared/format";
import { zonedDate } from "../shared/period";
import { LEVEL_META } from "./levels";

const MONTH = 30.44 * 86_400_000;

export function LevelTimeline({ history, tz, months = 12, now = Date.now() }: { history: LevelChange[]; tz: string; months?: number; now?: number }) {
  const t = useT(assessmentMessages);
  const locale = useLocale();
  const [ref, W] = useWidth(240, 600);
  const from = now - months * MONTH;
  const changes = [...history].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const x = (ms: number) => ((Math.max(from, Math.min(now, ms)) - from) / (now - from)) * W;
  // Segments: each change lasts until the next (or now).
  const segs = changes.map((c, i) => ({ c, start: Date.parse(c.at), end: i + 1 < changes.length ? Date.parse(changes[i + 1]!.at) : now })).filter((s) => s.end > from);
  const firstStart = changes.length ? Date.parse(changes[0]!.at) : now;
  const ticks: number[] = [];
  const d = new Date(from);
  for (let m = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1)).getTime(); m < now; m = Date.UTC(new Date(m).getUTCFullYear(), new Date(m).getUTCMonth() + 1, 1)) ticks.push(m);
  const H = 28;
  const label = changes.length ? t("timelineLabel", { count: changes.length, months }) : t("timelineEmpty", { months });
  return (
    <div ref={ref} className="w-full">
      <svg role="img" aria-label={label} width={W} height={H + 18} className="block">
        <defs>
          <pattern id="no-level" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <rect width="6" height="6" className="fill-surface-2" />
            <line x1="0" y1="0" x2="0" y2="6" className="stroke-line" strokeWidth="2" />
          </pattern>
        </defs>
        {firstStart > from && <rect x={0} y={0} width={x(firstStart)} height={H} rx={4} fill="url(#no-level)" />}
        {segs.map((s) => (
          <rect key={s.c.id} x={x(s.start)} y={0} width={Math.max(2, x(s.end) - x(s.start))} height={H} fill={LEVEL_META[s.c.level].color}>
            <title>{`${LEVEL_META[s.c.level].numeral} ${LEVEL_META[s.c.level].name} · ${formatDate(zonedDate(s.start, tz), locale)}`}</title>
          </rect>
        ))}
        {segs.filter((s) => s.start >= from).map((s) => (
          <line key={`m${s.c.id}`} x1={x(s.start)} x2={x(s.start)} y1={-2} y2={H + 2} className="stroke-fg" strokeWidth={1.5} />
        ))}
        {ticks.map((m) => (
          <text key={m} x={x(m)} y={H + 14} className="fill-fg-muted text-xs" textAnchor="middle">
            {new Intl.DateTimeFormat(locale === "id" ? "id-ID" : "en-GB", { month: "short", timeZone: tz }).format(m)}
          </text>
        ))}
      </svg>
      <ul className="sr-only">
        {changes.map((c) => (
          <li key={c.id}>{t("timelineChange", { level: `${LEVEL_META[c.level].numeral} ${LEVEL_META[c.level].name}`, date: formatDate(zonedDate(Date.parse(c.at), tz), locale) })}</li>
        ))}
      </ul>
    </div>
  );
}
