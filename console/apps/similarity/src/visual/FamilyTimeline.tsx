import { Link } from "react-router";
import type { Detection, FamilySummary } from "../api/schemas";
import { familyColor, familyName, newDetections, num, tickLabel, timeTicks, useST, useWidth } from "../shared/frame";

const ROW = 26;
const LABEL_W = 176;

/** Rows are families (latest activity first), dots their events sized by magnitude; rings are template detections
 * that are not catalogue members. */
export function FamilyTimeline({ families, detections, start, end, volcano }: { families: FamilySummary[]; detections: Detection[]; start: string; end: string; volcano: string }) {
  const t = useST();
  const [ref, width] = useWidth<HTMLDivElement>();
  const t0 = Date.parse(start) / 1000;
  const t1 = Date.parse(end) / 1000;
  const w = Math.max(160, width - LABEL_W);
  const x = (iso: string) => ((Date.parse(iso) / 1000 - t0) / (t1 - t0)) * w;
  const mags = families.flatMap((f) => f.members.map((m) => m.magnitude).filter((v): v is number => v !== null));
  const lo = mags.length ? Math.min(...mags) : 0;
  const hi = mags.length ? Math.max(...mags) : 1;
  const r = (m: number | null) => (m === null ? 3 : 2.5 + (5.5 * (m - lo)) / Math.max(hi - lo, 0.5));
  const ticks = timeTicks(t0, t1, Math.max(2, Math.floor(w / 110)));
  return (
    <div ref={ref} className="min-w-0">
      <div className="flex" aria-hidden>
        <div style={{ width: LABEL_W }} className="shrink-0" />
        <svg width={w} height={18} className="block overflow-visible">
          {ticks.map((v) => (
            <text key={v} x={((v - t0) / (t1 - t0)) * w} y={12} fontSize={12} textAnchor="middle" fill="var(--c-fg-muted)">
              {tickLabel(v, t1 - t0)}
            </text>
          ))}
        </svg>
      </div>
      <ul aria-label={t("timelineLabel", { n: families.length })} className="divide-y divide-line/60">
        {families.map((f, i) => {
          const dets = newDetections(f.members.map((m) => m.time), detections.filter((d) => d.family_id === f.id));
          const firing = f.rate?.firing;
          return (
            <li key={f.id} className="flex items-center" style={{ height: ROW }}>
              <div style={{ width: LABEL_W }} className="flex shrink-0 items-center gap-1.5 pe-2">
                <span aria-hidden className="size-2.5 shrink-0 rounded-full" style={{ background: familyColor(i) }} />
                <Link to={`/similarity/families/${encodeURIComponent(f.id)}?volcano=${encodeURIComponent(volcano)}`} className="min-w-0 truncate text-sm text-fg hover:underline">
                  {familyName(f)}
                </Link>
                <span className="ms-auto shrink-0 text-xs tabular-nums text-fg-muted">{t("familySizeShort", { n: f.size })}</span>
                {firing && <span className="shrink-0 rounded bg-warn-soft px-1 text-xs font-medium text-warn">{t("rateJumpShort")}</span>}
              </div>
              <svg width={w} height={ROW} className="block shrink-0" role="img" aria-label={t("rowLabel", { name: familyName(f), n: f.members.length, d: dets.length, cc: num(f.mean_cc, 2) })}>
                {ticks.map((v) => (
                  <line key={v} x1={((v - t0) / (t1 - t0)) * w} x2={((v - t0) / (t1 - t0)) * w} y1={0} y2={ROW} stroke="var(--c-line)" strokeWidth={0.5} />
                ))}
                {dets.map((d) => (
                  <circle key={d.id} cx={x(d.time)} cy={ROW / 2} r={3} fill="none" stroke={familyColor(i)} strokeWidth={1.2} />
                ))}
                {f.members.map((m) => (
                  <circle key={m.id} cx={x(m.time)} cy={ROW / 2} r={r(m.magnitude)} fill={familyColor(i)} fillOpacity={0.75} stroke="var(--c-surface)" strokeWidth={0.8}>
                    <title>{`${m.id} · ${m.time} · M ${num(m.magnitude, 1)}`}</title>
                  </circle>
                ))}
              </svg>
            </li>
          );
        })}
      </ul>
      <div className="mt-2 flex flex-wrap items-center gap-x-[var(--d-gap)] gap-y-1 text-xs text-fg-muted">
        <span className="inline-flex items-center gap-1">
          <svg aria-hidden width={34} height={12}>
            <circle cx={5} cy={6} r={2.5} fill="var(--c-fg-muted)" />
            <circle cx={22} cy={6} r={5.5} fill="var(--c-fg-muted)" />
          </svg>
          {t("legendMagnitude", { lo: num(lo, 1), hi: num(hi, 1) })}
        </span>
        <span className="inline-flex items-center gap-1">
          <svg aria-hidden width={12} height={12}>
            <circle cx={6} cy={6} r={3} fill="none" stroke="var(--c-fg-muted)" strokeWidth={1.2} />
          </svg>
          {t("legendDetection")}
        </span>
      </div>
    </div>
  );
}
