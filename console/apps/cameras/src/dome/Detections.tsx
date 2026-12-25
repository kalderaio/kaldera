import { useState } from "react";
import { Link } from "react-router";
import { formatDateTime, formatNumber } from "@openkaldera/i18n";
import { useT } from "@openkaldera/app-sdk";
import type { CameraDetection, Roi } from "./api";
import { domeMessages } from "./messages";
import { useWidth } from "./useWidth";

const KIND_CLASS = { rockfall: "text-warn", incandescence: "text-bad" } as const;
const LANE = 18;
const M = { l: 72, r: 8, t: 4, b: 20 };

/** Each region a lane across the range with a tick per detection (solid when linked to a seismic event). */
export function DetectionLanes({ detections, rois, from, to, selected, onSelect }: { detections: CameraDetection[]; rois: Roi[]; from: number; to: number; selected: string | null; onSelect: (roi: string | null) => void }) {
  const t = useT(domeMessages);
  const [ref, w] = useWidth<HTMLDivElement>(560);
  const ids = [...new Set([...rois.map((r) => r.id), ...detections.map((d) => d.roi_id)])];
  const name = (id: string) => rois.find((r) => r.id === id)?.name || id;
  const kind = (id: string) => rois.find((r) => r.id === id)?.kind ?? detections.find((d) => d.roi_id === id)?.kind ?? "rockfall";
  const pw = Math.max(10, w - M.l - M.r);
  const height = M.t + ids.length * LANE + M.b;
  const x = (ms: number) => M.l + ((ms - from) / Math.max(1, to - from)) * pw;
  const days = (to - from) / 86_400_000;
  const tick = (ms: number) => formatDateTime(ms, days > 2 ? { month: "short", day: "numeric" } : { hour: "2-digit", minute: "2-digit" });
  return (
    <div ref={ref} className="w-full">
      {w > 0 && ids.length > 0 && (
        <svg width={w} height={height} role="img" aria-label={t("detLanesAria", { n: detections.length, regions: ids.length })} className="block">
          {ids.map((id, i) => {
            const y = M.t + i * LANE;
            const mine = detections.filter((d) => d.roi_id === id);
            return (
              <g key={id} className={KIND_CLASS[kind(id)]}>
                {selected === id && <rect x={0} y={y} width={w} height={LANE} className="fill-accent-soft" />}
                <text x={M.l - 6} y={y + 13} textAnchor="end" fontSize={12} className="fill-fg-muted">
                  {name(id).slice(0, 10)}
                </text>
                <line x1={M.l} x2={M.l + pw} y1={y + LANE / 2} y2={y + LANE / 2} className="stroke-line" />
                {mine.map((d) => {
                  const cx = x(Date.parse(d.time));
                  return <line key={d.id} x1={cx} x2={cx} y1={y + 3} y2={y + LANE - 3} stroke="currentColor" strokeWidth={d.event_id ? 2.5 : 1.5} strokeOpacity={d.event_id ? 1 : 0.55} />;
                })}
              </g>
            );
          })}
          {[0, 0.25, 0.5, 0.75, 1].map((f) => (
            <text key={f} x={M.l + f * pw} y={height - 6} textAnchor={f === 0 ? "start" : f === 1 ? "end" : "middle"} fontSize={12} className="fill-fg-muted">
              {tick(from + f * (to - from))}
            </text>
          ))}
        </svg>
      )}
      {ids.length > 1 && (
        <div role="group" aria-label={t("detRegion")} className="mt-1 flex flex-wrap gap-1">
          {[null, ...ids].map((id) => (
            <button key={id ?? "all"} type="button" aria-pressed={selected === id} onClick={() => onSelect(id)} className={`rounded-md border border-line px-2 py-0.5 text-xs ${selected === id ? "bg-accent-soft font-medium text-fg" : "text-fg-muted hover:bg-surface-2"}`}>
              {id === null ? t("detAllRegions") : name(id)}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** The camera's detections over the range, newest first: what, where, how strong and the seismic event it joined. */
export function DetectionList({ detections, rois, from, to }: { detections: CameraDetection[]; rois: Roi[]; from: number; to: number }) {
  const t = useT(domeMessages);
  const [roi, setRoi] = useState<string | null>(null);
  if (detections.length === 0) return <p className="text-sm text-fg-muted">{t("detNone")}</p>;
  const shown = detections.filter((d) => roi === null || d.roi_id === roi).reverse();
  const name = (id: string) => rois.find((r) => r.id === id)?.name || id;
  const value = (d: CameraDetection) =>
    d.kind === "rockfall" ? formatNumber(d.value, { style: "percent", maximumFractionDigits: 1 }) : t("detHotPx", { n: formatNumber(d.value, { maximumFractionDigits: 0 }) });
  return (
    <div className="grid gap-2">
      <DetectionLanes detections={detections} rois={rois} from={from} to={to} selected={roi} onSelect={setRoi} />
      <div className="max-h-80 overflow-auto">
        <table className="w-full text-sm">
          <caption className="sr-only">{t("detTitle", { n: shown.length })}</caption>
          <thead className="sticky top-0 bg-surface text-xs text-fg-muted">
            <tr>
              <th className="px-2 py-1 text-start font-normal">{t("detTime")}</th>
              <th className="px-2 py-1 text-start font-normal">{t("detRegion")}</th>
              <th className="px-2 py-1 text-start font-normal">{t("roiKind")}</th>
              <th className="px-2 py-1 text-end font-normal">{t("detValue")}</th>
              <th className="px-2 py-1 text-start font-normal">{t("detEvent")}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line/60">
            {shown.map((d) => (
              <tr key={d.id}>
                <td className="px-2 py-0.5 whitespace-nowrap tabular-nums">{formatDateTime(d.time, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}</td>
                <td className="px-2 py-0.5">{name(d.roi_id)}</td>
                <td className="px-2 py-0.5">
                  <span className="inline-flex items-center gap-1.5">
                    <span aria-hidden className={`inline-block size-2 rounded-full bg-current ${KIND_CLASS[d.kind]}`} />
                    {t(`kind_${d.kind}`)}
                  </span>
                </td>
                <td className="px-2 py-0.5 text-end whitespace-nowrap tabular-nums">{value(d)}</td>
                <td className="px-2 py-0.5">
                  {d.event_id ? (
                    <Link to={`/picker?event=${encodeURIComponent(d.event_id)}`} className="text-link hover:underline">
                      {d.event_type ? t("detEventTyped", { type: d.event_type }) : t("detEventLink")}
                    </Link>
                  ) : (
                    <span className="text-fg-muted">—</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
