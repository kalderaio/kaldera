import { useMediaHistogram } from "@openkaldera/sdk";
import { coverage, dayWindow, slots } from "../model";
import { fmt, useCamerasT } from "../text";

/** Bar height is the share of expected frames that arrived, so a gap stands out. */
export function DayStrip({ sid, day, intervalS, since, hour, onHour, now }: { sid: string; day: string; intervalS: number; since: string | null; hour: number | null; onHour: (h: number | null) => void; now: number }) {
  const t = useCamerasT();
  const { from, to } = dayWindow(day);
  const q = useMediaHistogram(sid, from, to, 3600);
  const s = slots(q.data?.buckets ?? [], from, to, 3600, intervalS, now, since);
  const cov = coverage(s);
  return (
    <div>
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
        <p className="text-sm text-fg">
          {cov === null ? t("coverageNone") : t("coverage", { pct: fmt.pct(cov), files: s.reduce((n, x) => n + x.files, 0) })}
        </p>
        {hour !== null && (
          <button type="button" className="text-sm text-accent hover:underline" onClick={() => onHour(null)}>
            {t("wholeDay")}
          </button>
        )}
      </div>
      <div role="group" aria-label={t("hoursOf", { day: fmt.day(from) })} className="flex h-20 items-end gap-0.5">
        {s.map((x, i) => {
          const share = x.expected ? Math.min(1, x.files / x.expected) : x.files ? 1 : 0;
          const tone = x.expected === 0 ? "bg-line" : share >= 0.9 ? "bg-ok" : share > 0 ? "bg-warn" : "bg-bad";
          const label = x.expected ? t("hourBar", { hour: fmt.hour(x.start), files: x.files, expected: x.expected }) : t("hourFuture", { hour: fmt.hour(x.start) });
          return (
            <button
              key={x.start}
              type="button"
              title={label}
              aria-label={label}
              aria-pressed={hour === i}
              disabled={x.files === 0}
              onClick={() => onHour(hour === i ? null : i)}
              className={`flex h-full flex-1 items-end rounded-sm focus-visible:outline-2 focus-visible:outline-accent ${hour === i ? "bg-accent-soft ring-1 ring-accent" : "hover:bg-surface-2"}`}
            >
              <span className={`block w-full rounded-sm ${tone}`} style={{ height: `${x.expected === 0 ? 4 : Math.max(6, share * 100)}%` }} />
            </button>
          );
        })}
      </div>
      <div aria-hidden className="mt-1 flex justify-between text-xs text-fg-muted">
        <span>00:00</span>
        <span>06:00</span>
        <span>12:00</span>
        <span>18:00</span>
        <span>24:00</span>
      </div>
    </div>
  );
}
