import { useLayoutEffect, useRef, useState } from "react";
import type { WeekTrend } from "../model/reports";
import { fmt, usePT } from "../shared/text";

const H = 240;
const PAD = { l: 32, r: 12, t: 12, b: 26 };

/** Created and completed per week as paired bars, with the open count as a line: is the backlog growing? */
export function TrendChart({ weeks }: { weeks: WeekTrend[] }) {
  const t = usePT();
  const box = useRef<HTMLElement>(null);
  const [W, setW] = useState(720);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => setW(Math.max(280, el.clientWidth)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const max = Math.max(1, ...weeks.flatMap((w) => [w.created, w.completed, w.open]));
  const iw = W - PAD.l - PAD.r;
  const ih = H - PAD.t - PAD.b;
  const step = iw / weeks.length;
  const bw = Math.min(14, step / 3);
  const y = (v: number) => PAD.t + ih - (v / max) * ih;
  const line = weeks.map((w, i) => `${i ? "L" : "M"}${PAD.l + step * i + step / 2},${y(w.open)}`).join(" ");
  const ticks = [0, Math.round(max / 2), max];
  const first = weeks[0];
  const last = weeks[weeks.length - 1];
  const name = first && last ? t("trendSummary", { weeks: weeks.length, created: weeks.reduce((n, w) => n + w.created, 0), completed: weeks.reduce((n, w) => n + w.completed, 0), openFrom: first.open, openTo: last.open }) : "";
  return (
    <figure ref={box} className="m-0 min-w-0">
      <svg role="img" aria-label={name} viewBox={`0 0 ${W} ${H}`} className="block h-auto w-full">
        {ticks.map((v) => (
          <g key={v}>
            <line x1={PAD.l} x2={W - PAD.r} y1={y(v)} y2={y(v)} stroke="var(--c-line)" strokeDasharray={v ? "2 3" : undefined} />
            <text x={PAD.l - 6} y={y(v) + 3} textAnchor="end" fontSize="12" fill="var(--c-fg-muted)">{v}</text>
          </g>
        ))}
        {weeks.map((w, i) => {
          const cx = PAD.l + step * i + step / 2;
          return (
            <g key={w.week}>
              <rect x={cx - bw - 1} y={y(w.created)} width={bw} height={PAD.t + ih - y(w.created)} rx={2} fill="var(--c-fg-subtle)" opacity={0.55}>
                <title>{t("trendCreated", { count: w.created })}</title>
              </rect>
              <rect x={cx + 1} y={y(w.completed)} width={bw} height={PAD.t + ih - y(w.completed)} rx={2} fill="var(--c-ok)">
                <title>{t("trendCompleted", { count: w.completed })}</title>
              </rect>
              {i % Math.ceil(56 / step) === 0 && (
                <text x={cx} y={H - 8} textAnchor="middle" fontSize="12" fill="var(--c-fg-muted)">{fmt.day(w.week)}</text>
              )}
            </g>
          );
        })}
        <path d={line} fill="none" stroke="var(--c-accent)" strokeWidth={2} />
        {weeks.map((w, i) => (
          <circle key={w.week} cx={PAD.l + step * i + step / 2} cy={y(w.open)} r={3} fill="var(--c-surface)" stroke="var(--c-accent)" strokeWidth={2}>
            <title>{t("trendOpen", { count: w.open })}</title>
          </circle>
        ))}
      </svg>
      <figcaption className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-fg-muted">
        <span className="inline-flex items-center gap-1.5"><span aria-hidden className="size-2.5 rounded-sm bg-fg-subtle/55" />{t("legendCreated")}</span>
        <span className="inline-flex items-center gap-1.5"><span aria-hidden className="size-2.5 rounded-sm bg-ok" />{t("legendCompleted")}</span>
        <span className="inline-flex items-center gap-1.5"><span aria-hidden className="h-0.5 w-4 rounded bg-accent" />{t("legendOpen")}</span>
      </figcaption>
    </figure>
  );
}
