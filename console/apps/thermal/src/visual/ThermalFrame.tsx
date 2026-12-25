import { useState, type PointerEvent, type ReactNode } from "react";
import { mediaUrl, useMediaObjectUrl } from "@openkaldera/sdk";
import { FRAME_ROI, type Roi, type Sample } from "../api/schemas";
import { useTT } from "../shared/frame";
import { degC, metricOf, roiName, roiState, STATE_COLOR } from "../shared/ui";

type Shape = Pick<Roi, "id" | "label" | "polygon" | "metric" | "threshold_c"> & { latest?: Sample | null };

const centroid = (pts: [number, number][]) => {
  const n = Math.max(1, pts.length);
  return [pts.reduce((s, p) => s + p[0], 0) / n, pts.reduce((s, p) => s + p[1], 0) / n] as const;
};

/**
 * A thermal frame with its regions drawn where they are measured, each with its latest temperature. While drawing,
 * a click adds a point (as fractions of the frame) and the open outline follows.
 */
export function ThermalFrame({ sid, sha256, rois, label, selected, draft, onPick, compact, footer }: {
  sid: string;
  sha256: string | null;
  rois: Shape[];
  label: string;
  selected?: string | null;
  draft?: [number, number][];
  onPick?: (p: [number, number]) => void;
  compact?: boolean;
  footer?: ReactNode;
}) {
  const t = useTT();
  const img = useMediaObjectUrl(sha256 ? mediaUrl(sid, sha256) : null);
  const [aspect, setAspect] = useState(4 / 3);
  const shown = rois.filter((r) => r.id !== FRAME_ROI);
  const pick = (e: PointerEvent<HTMLDivElement>) => {
    if (!onPick) return;
    const box = e.currentTarget.getBoundingClientRect();
    const x = Math.max(0, Math.min(1, (e.clientX - box.left) / box.width));
    const y = Math.max(0, Math.min(1, (e.clientY - box.top) / box.height));
    onPick([Math.round(x * 1000) / 1000, Math.round(y * 1000) / 1000]);
  };
  const words = shown.map((r) => `${roiName(t, r)} ${r.latest ? degC(metricOf(r.latest, r.metric)) : t("noReading")}`).join(", ");
  return (
    <figure className="m-0 min-w-0">
      <div
        role={onPick ? undefined : "img"}
        aria-label={onPick ? undefined : t("frameLabel", { camera: label, regions: words || t("noRegions") })}
        onPointerDown={onPick ? pick : undefined}
        className={`relative w-full overflow-hidden rounded-lg bg-[var(--th-frame-bg)] ${onPick ? "cursor-crosshair touch-none" : ""}`}
        style={{ aspectRatio: String(aspect) }}
      >
        {img.src ? (
          <img src={img.src} alt="" draggable={false} className="absolute inset-0 size-full select-none object-fill" onLoad={(e) => e.currentTarget.naturalHeight && setAspect(e.currentTarget.naturalWidth / e.currentTarget.naturalHeight)} />
        ) : (
          <div aria-hidden className="absolute inset-0 grid place-items-center bg-gradient-to-b from-[var(--th-ramp-1)] to-[var(--th-frame-bg)] text-xs text-white/80">
            {!sha256 ? t("noFrame") : img.failed ? t("frameUnavailable") : t("frameLoading")}
          </div>
        )}
        <svg aria-hidden viewBox="0 0 1 1" preserveAspectRatio="none" className="pointer-events-none absolute inset-0 size-full">
          {shown.map((r) => {
            const st = roiState(r, r.latest ?? null);
            const on = selected === r.id;
            return (
              <polygon key={r.id} points={r.polygon.map((p) => p.join(",")).join(" ")} fill={STATE_COLOR[st]} fillOpacity={on ? 0.28 : st === "hot" ? 0.22 : 0.1}
                stroke={STATE_COLOR[st]} strokeWidth={on ? 3 : 2} vectorEffect="non-scaling-stroke" strokeDasharray={st === "none" ? "4 3" : undefined} />
            );
          })}
          {draft && draft.length > 0 && (
            <polyline points={[...draft, ...(draft.length > 2 ? [draft[0]!] : [])].map((p) => p.join(",")).join(" ")} fill="var(--th-roi)" fillOpacity={0.15} stroke="var(--th-roi)" strokeWidth={2} strokeDasharray="5 3" vectorEffect="non-scaling-stroke" />
          )}
        </svg>
        {draft?.map((p, i) => (
          <span key={i} aria-hidden className="pointer-events-none absolute size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-[var(--th-roi)]" style={{ left: `${p[0] * 100}%`, top: `${p[1] * 100}%` }} />
        ))}
        {shown.map((r) => {
          const [cx, cy] = centroid(r.polygon);
          const st = roiState(r, r.latest ?? null);
          return (
            <span key={r.id} aria-hidden className={`pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 whitespace-nowrap rounded px-1.5 py-0.5 font-medium tabular-nums text-white shadow ${compact ? "text-xs" : "text-sm"}`}
              style={{ left: `${cx * 100}%`, top: `${cy * 100}%`, background: st === "hot" ? "var(--c-bad)" : st === "anomalous" ? "rgb(160 90 0 / 0.9)" : "rgb(0 0 0 / 0.6)" }}>
              {!compact && <span className="me-1 font-normal opacity-90">{roiName(t, r)}</span>}
              {r.latest ? degC(metricOf(r.latest, r.metric)) : "—"}
            </span>
          );
        })}
      </div>
      {footer && <figcaption className="mt-1.5">{footer}</figcaption>}
    </figure>
  );
}

/** The ramp between the coldest and hottest pixel of a frame. */
export function TempScale({ lo, hi }: { lo: number | null; hi: number | null }) {
  const t = useTT();
  if (lo === null || hi === null) return null;
  return (
    <div className="flex items-center gap-2 text-xs tabular-nums text-fg-muted">
      <span>{degC(lo)}</span>
      <span aria-hidden className="h-2 min-w-16 flex-1 rounded-full" style={{ background: "linear-gradient(90deg, var(--th-ramp-1), var(--th-ramp-2), var(--th-ramp-3), var(--th-ramp-4), var(--th-ramp-5))" }} />
      <span>{degC(hi)}</span>
      <span className="sr-only">{t("frameSpan", { lo: degC(lo), hi: degC(hi) })}</span>
    </div>
  );
}
