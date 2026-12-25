/**
 * Plume observations drawn over time beside the volcano, on the volcano's own height scale (metres and feet), with
 * the seismic event rate and RSAM below on the same time axis and each notice sent marked in its colour code.
 */
import type { KeyboardEvent } from "react";
import type { Notice, Observation } from "../api/schemas";
import { FT_PER_M } from "../model/vona";
import { CODE_COLOR } from "../shared/codes";
import { ASH, COMPASS_DEG, conePath, heightScale, useWidth } from "../shared/PlumeProfile";
import { fmt, useAT } from "../text";

const SOURCE_SHAPE: Record<Observation["source"], "circle" | "square" | "diamond" | "triangle"> = { visual: "circle", camera: "square", pilot: "triangle", satellite: "diamond", radar: "diamond", other: "circle" };
const RSAM_COLORS = ["var(--color-accent)", "#7c5cff", "#0ca678"];

export function ActivityChart({
  from,
  to,
  observations,
  rate,
  rsam,
  notices,
  summitM,
  onPick,
}: {
  from: number;
  to: number;
  observations: Observation[];
  rate: { t: number; count: number }[];
  rsam: { station: string; points: { t: number; v: number }[] }[];
  notices: Notice[];
  summitM: number | null;
  onPick: (o: Observation) => void;
}) {
  const t = useAT();
  const [ref, width] = useWidth(800);
  const VW = Math.round(Math.min(200, Math.max(96, width * 0.24)));
  const L = VW + 8;
  const R = 50;
  const plotW = width - L - R;
  const x = (ms: number) => L + ((ms - from) / Math.max(1, to - from)) * plotW;
  const H1 = 230;
  const H2 = 76;
  const H3 = 76;
  const GAP = 26;
  const top1 = 36;
  const top2 = H1 + GAP;
  const top3 = top2 + H2 + GAP;
  const total = top3 + H3 + 22;

  const asl = (o: Observation) => (o.height_m === null ? null : o.height_ref === "abv_source" ? o.height_m + (summitM ?? 0) : o.height_m);
  const heights = observations.map(asl).filter((v): v is number => v !== null);
  const s = heightScale(summitM, heights.length ? Math.max(...heights) : null, top1, H1);
  const summit = summitM ?? s.yMax * 0.45;
  const ySummit = s.y(summit);
  const cx = VW * 0.5;
  const rMax = Math.max(1, ...rate.map((r) => r.count));
  const binW = rate.length > 1 ? Math.max(1, x(rate[1]!.t) - x(rate[0]!.t) - 1) : 4;
  const allRsam = rsam.flatMap((r) => r.points.map((p) => p.v)).filter((v) => v > 0);
  const vMax = Math.max(1, ...allRsam);
  const y3 = (v: number) => top3 + H3 - (v / vMax) * (H3 - 4);
  const sent = notices.filter((n) => n.status === "sent" && n.sent_at && Date.parse(n.sent_at) >= from && Date.parse(n.sent_at) <= to);
  const nTicks = width < 520 ? 3 : 5;
  const ticks = Array.from({ length: nTicks }, (_, i) => from + ((to - from) * i) / (nTicks - 1));
  const summary = t("chartSummary", { observations: observations.length, events: rate.reduce((a, r) => a + r.count, 0), notices: sent.length });
  const colW = Math.max(3, Math.min(10, plotW / Math.max(30, observations.length * 2)));

  return (
    <div ref={ref} className="w-full">
      <svg role="group" aria-label={summary} width={width} height={total} className="block text-fg-muted">
        {s.ticksM.map((m) => (
          <g key={`m${m}`}>
            <line x1={VW * 0.15} x2={width - R} y1={s.y(m)} y2={s.y(m)} stroke="currentColor" strokeOpacity={m === 0 ? 0.5 : 0.12} />
            <text x={L + 2} y={s.y(m) - 3} fontSize={12} fill="currentColor">
              {m === 0 ? "" : t("hM", { v: fmt.num(m) })}
            </text>
          </g>
        ))}
        {s.ticksFt.map((f) => (
          <text key={`f${f}`} x={width - R + 6} y={s.y(f / FT_PER_M) + 4} fontSize={12} fill="currentColor">
            {f >= 1000 ? t("hKft", { v: fmt.num(f / 1000) }) : fmt.num(f)}
          </text>
        ))}
        <text x={width - R + 6} y={top1 - 16} fontSize={12} fill="currentColor">
          {t("hFtShort")}
        </text>
        <text x={L} y={12} fontSize={12} fontWeight={600} fill="var(--color-fg)">
          {t("timelinePlume")}
        </text>
        <path d={conePath(cx, ySummit, H1, Math.min(VW * 0.48, (H1 - ySummit) * 2.2))} fill="var(--color-surface-2)" stroke="currentColor" strokeWidth={1.5} strokeLinejoin="round" />
        <line x1={cx + 8} x2={width - R} y1={ySummit} y2={ySummit} stroke="currentColor" strokeOpacity={0.55} strokeDasharray="2 3" />
        {summitM !== null && (
          <text x={cx} y={ySummit - 6} fontSize={12} textAnchor="middle" fill="currentColor">
            {VW < 140 ? t("hM", { v: fmt.num(summitM) }) : t("plumeSummit", { height: t("hM", { v: fmt.num(summitM) }) })}
          </text>
        )}
        {sent.map((n) => (
          <line key={n.id} x1={x(Date.parse(n.sent_at!))} x2={x(Date.parse(n.sent_at!))} y1={top1} y2={top3 + H3} stroke={CODE_COLOR[n.current_code]} strokeWidth={2} strokeDasharray="4 3" />
        ))}
        {observations.map((o) => {
          const h = asl(o);
          const ox = x(Date.parse(o.observed_at));
          const label = h === null ? t("chartPointNone", { source: t(`src_${o.source}`), time: fmt.dateTime(o.observed_at) }) : t("chartPoint", { height: fmt.num(Math.round(h)), source: t(`src_${o.source}`), time: fmt.dateTime(o.observed_at) });
          const pick = { role: "button", tabIndex: 0, "aria-label": label, onClick: () => onPick(o), onKeyDown: (e: KeyboardEvent) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), onPick(o)) } as const;
          if (h === null)
            return (
              <g key={o.id} {...pick} className="cursor-pointer focus:outline-none [&:focus-visible>*]:stroke-[var(--color-accent)]">
                <title>{label}</title>
                <circle cx={ox} cy={ySummit - 8} r={4} fill="none" stroke="currentColor" strokeDasharray="2 2" />
              </g>
            );
          const yTop = s.y(h);
          const deg = COMPASS_DEG[o.direction];
          const fill = ASH[o.colour];
          const shape = SOURCE_SHAPE[o.source];
          return (
            <g key={o.id} {...pick} className="cursor-pointer focus:outline-none [&:focus-visible>*]:stroke-[var(--color-accent)]">
              <title>{label}</title>
              <path d={`M${ox - colW * 0.3},${ySummit} L${ox - colW / 2},${yTop} L${ox + colW / 2},${yTop} L${ox + colW * 0.3},${ySummit} Z`} fill={fill} stroke="var(--color-fg)" strokeOpacity={0.35} />
              {shape === "square" ? (
                <rect x={ox - 4.5} y={yTop - 4.5} width={9} height={9} fill={fill} stroke="var(--color-fg)" strokeWidth={1.5} />
              ) : shape === "triangle" ? (
                <path d={`M${ox},${yTop - 6} L${ox + 5.5},${yTop + 4} L${ox - 5.5},${yTop + 4} Z`} fill={fill} stroke="var(--color-fg)" strokeWidth={1.5} />
              ) : shape === "diamond" ? (
                <path d={`M${ox},${yTop - 6} L${ox + 6},${yTop} L${ox},${yTop + 6} L${ox - 6},${yTop} Z`} fill={fill} stroke="var(--color-fg)" strokeWidth={1.5} />
              ) : (
                <circle cx={ox} cy={yTop} r={5} fill={fill} stroke="var(--color-fg)" strokeWidth={1.5} />
              )}
              {deg !== undefined && (
                <g transform={`rotate(${deg} ${ox} ${yTop - 16})`}>
                  <line x1={ox} y1={yTop - 10} x2={ox} y2={yTop - 21} stroke="var(--color-fg)" strokeWidth={1.5} />
                  <path d={`M${ox},${yTop - 24} l-3.5,5 h7 Z`} fill="var(--color-fg)" />
                </g>
              )}
              {o.top_obscured && <path d={`M${ox - 4},${yTop - 9} L${ox},${yTop - 13} L${ox + 4},${yTop - 9}`} fill="none" stroke="var(--color-fg)" strokeWidth={1.5} />}
            </g>
          );
        })}

        <text x={VW - 4} y={top2 + H2 / 2} fontSize={12} textAnchor="end" fill="currentColor">
          {t("timelineRate")}
        </text>
        <text x={L} y={top2 - 6} fontSize={12} fill="currentColor">
          {t("chartRate", { max: fmt.num(rMax) })}
        </text>
        <line x1={L} x2={width - R} y1={top2 + H2} y2={top2 + H2} stroke="currentColor" strokeOpacity={0.3} />
        {rate.map((r) => {
          const h = (r.count / rMax) * (H2 - 4);
          return <rect key={r.t} x={x(r.t)} y={top2 + H2 - h} width={binW} height={h} fill="var(--color-info)" opacity={0.75} />;
        })}

        <text x={VW - 4} y={top3 + H3 / 2} fontSize={12} textAnchor="end" fill="currentColor">
          {t("timelineRsam")}
        </text>
        <line x1={L} x2={width - R} y1={top3 + H3} y2={top3 + H3} stroke="currentColor" strokeOpacity={0.3} />
        {rsam.map((r, i) =>
          r.points.length > 1 ? <path key={r.station} d={r.points.map((p, k) => `${k ? "L" : "M"}${x(p.t).toFixed(1)},${y3(p.v).toFixed(1)}`).join(" ")} fill="none" stroke={RSAM_COLORS[i % RSAM_COLORS.length]} strokeWidth={1.5} /> : null,
        )}
        {ticks.map((tk, i) => (
          <text key={tk} x={x(tk)} y={total - 4} fontSize={12} textAnchor={i === 0 ? "start" : i === ticks.length - 1 ? "end" : "middle"} fill="currentColor">
            {fmt.date(tk)}
          </text>
        ))}
      </svg>
      <ul aria-hidden className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-fg-muted">
        <li>{t("legendShapes")}</li>
        <li>{t("legendArrows")}</li>
        {rsam.map((r, i) => (
          <li key={r.station} className="inline-flex items-center gap-1.5">
            <span className="inline-block h-0.5 w-4" style={{ background: RSAM_COLORS[i % RSAM_COLORS.length] }} />
            {t("legendRsam", { station: r.station })}
          </li>
        ))}
        <li className="inline-flex items-center gap-1.5">
          <span className="inline-block h-3 w-0 border-s-2 border-dashed border-fg-muted" />
          {t("legendNotice")}
        </li>
      </ul>
    </div>
  );
}
