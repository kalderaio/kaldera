import { useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { formatNumber } from "@openkaldera/i18n";
import { useT } from "@openkaldera/app-sdk";
import type { Baseline, CameraBody, Profile } from "./api";
import { domeMessages } from "./messages";
import { ageOpacity, keyStep, moveBaseline, moveRect, outline, rectFromDrag, resizeRect, type BaseHandle } from "./model";
import { useWidth } from "./useWidth";

type Grab = { kind: "base"; handle: BaseHandle } | { kind: "roi"; i: number; size: boolean };
type Drag = { grab: Grab; x: number; y: number; start: CameraBody } | { draw: true; x: number; y: number; fx: number; fy: number; cx: number; cy: number };

const pct = (v: number) => formatNumber(v, { style: "percent", maximumFractionDigits: 1 });
const ROI_CLASS = { rockfall: "text-warn", incandescence: "text-bad" } as const;

/** Applies one grab's move by (dx, dy) image fractions to a camera's settings. */
export function applyGrab(b: CameraBody, g: Grab, dx: number, dy: number): CameraBody {
  if (g.kind === "base") return b.baseline ? { ...b, baseline: moveBaseline(b.baseline, g.handle, dx, dy) } : b;
  return { ...b, rois: b.rois.map((r, i) => (i !== g.i ? r : g.size ? resizeRect(r, dx, dy) : moveRect(r, dx, dy))) };
}

/**
 * The newest still with what the service measures on it: the dome's foot and the band searched above it, the
 * regions watched for rockfall and glow, and dome outlines from pale (old) to strong (new). When editing, the foot's
 * ends, the line and each region (body and corner) can be dragged or moved with the arrow keys; drawing adds a region.
 */
export function StillOverlay({
  src,
  alt,
  body,
  profiles,
  editable,
  drawing,
  onChange,
  onDrawn,
}: {
  src: string | null;
  alt: string;
  body: CameraBody;
  profiles: Profile[];
  editable: boolean;
  drawing: boolean;
  onChange: (b: CameraBody) => void;
  onDrawn: (r: { x: number; y: number; w: number; h: number }) => void;
}) {
  const t = useT(domeMessages);
  const [ref, w] = useWidth<HTMLDivElement>(640);
  const [nat, setNat] = useState<{ w: number; h: number } | null>(null);
  const drag = useRef<Drag | null>(null);
  const [box, setBox] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const h = Math.round(w * (nat ? nat.h / nat.w : 9 / 16));
  const X = (f: number) => f * w;
  const Y = (f: number) => f * h;
  const bl = body.baseline;
  const shaped = profiles.filter((p) => p.x_m && p.h_m);
  const lines = bl && nat ? shaped.map((p) => outline(p, bl, body.distance_m, body.hfov_deg, nat.w, nat.h)) : [];

  const local = (e: PointerEvent) => {
    const r = (e.currentTarget as Element).closest("svg")!.getBoundingClientRect();
    return { x: (e.clientX - r.left) / (r.width || w), y: (e.clientY - r.top) / (r.height || h) };
  };
  const grab = (g: Grab) => (e: PointerEvent) => {
    if (!editable || drawing) return;
    e.stopPropagation();
    (e.currentTarget as Element).closest("svg")!.setPointerCapture?.(e.pointerId);
    drag.current = { grab: g, x: e.clientX, y: e.clientY, start: body };
  };
  const onDown = (e: PointerEvent<SVGSVGElement>) => {
    if (!editable || !drawing) return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    const p = local(e);
    drag.current = { draw: true, x: e.clientX, y: e.clientY, fx: p.x, fy: p.y, cx: p.x, cy: p.y };
    setBox(rectFromDrag(p, p));
  };
  const onMove = (e: PointerEvent<SVGSVGElement>) => {
    const d = drag.current;
    if (!d) return;
    if ("draw" in d) {
      const p = local(e);
      d.cx = p.x;
      d.cy = p.y;
      setBox(rectFromDrag({ x: d.fx, y: d.fy }, p));
      return;
    }
    const r = e.currentTarget.getBoundingClientRect();
    onChange(applyGrab(d.start, d.grab, (e.clientX - d.x) / (r.width || w), (e.clientY - d.y) / (r.height || h)));
  };
  const onUp = () => {
    const d = drag.current;
    drag.current = null;
    if (d && "draw" in d) {
      const r = rectFromDrag({ x: d.fx, y: d.fy }, { x: d.cx, y: d.cy });
      setBox(null);
      if (r.w >= 0.01 && r.h >= 0.01) onDrawn(r);
    }
  };
  const keys = (g: Grab) => (e: KeyboardEvent) => {
    const s = keyStep(e.key, e.shiftKey);
    if (!s || !editable) return;
    e.preventDefault();
    onChange(applyGrab(body, g, s.dx, s.dy));
  };
  const handle = (g: Grab, label: string, cx: number, cy: number) => (
    <g
      role="button"
      tabIndex={0}
      aria-label={label}
      onPointerDown={grab(g)}
      onKeyDown={keys(g)}
      className="cursor-grab outline-none [&:focus-visible>circle:last-child]:stroke-[3]"
    >
      <circle cx={cx} cy={cy} r={14} fill="transparent" />
      <circle cx={cx} cy={cy} r={6} className="fill-surface stroke-accent" strokeWidth={2} />
    </g>
  );

  const search = (b: Baseline) => {
    const up = b.search * h;
    return `${X(b.x0)},${Y(b.y0)} ${X(b.x1)},${Y(b.y1)} ${X(b.x1)},${Y(b.y1) - up} ${X(b.x0)},${Y(b.y0) - up}`;
  };
  const label = t("overlayLabel", { rois: body.rois.length, profiles: lines.length });

  return (
    <div ref={ref} className="relative w-full select-none overflow-hidden rounded-md bg-black" style={{ height: h || undefined }}>
      {src ? (
        <img src={src} alt={alt} width={w} height={h} onLoad={(e) => setNat({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })} className="absolute inset-0 size-full object-fill" draggable={false} />
      ) : (
        <div role="img" aria-label={alt} className="absolute inset-0 animate-pulse bg-surface-2 motion-reduce:animate-none" />
      )}
      {w > 0 && (
        <svg
          width={w}
          height={h}
          role="group"
          aria-label={label}
          className={`absolute inset-0 touch-none ${drawing ? "cursor-crosshair" : ""}`}
          onPointerDown={onDown}
          onPointerMove={onMove}
          onPointerUp={onUp}
          onPointerCancel={onUp}
        >
          {bl && <polygon points={search(bl)} className="fill-accent" fillOpacity={0.12} />}
          {lines.map((pts, i) => (
            <polyline
              key={i}
              points={pts.map((p) => `${X(p.x)},${Y(p.y)}`).join(" ")}
              fill="none"
              className="stroke-accent"
              strokeWidth={i === lines.length - 1 ? 2.5 : 1.5}
              strokeOpacity={ageOpacity(i, lines.length)}
              strokeLinejoin="round"
            />
          ))}
          {bl && (
            <g>
              <line x1={X(bl.x0)} y1={Y(bl.y0)} x2={X(bl.x1)} y2={Y(bl.y1)} stroke="black" strokeOpacity={0.5} strokeWidth={5} />
              <line
                x1={X(bl.x0)}
                y1={Y(bl.y0)}
                x2={X(bl.x1)}
                y2={Y(bl.y1)}
                className={`stroke-accent ${editable && !drawing ? "cursor-move" : ""}`}
                strokeWidth={2.5}
                strokeDasharray="8 4"
                onPointerDown={grab({ kind: "base", handle: "line" })}
              />
            </g>
          )}
          {body.rois.map((r, i) => (
            <g key={`${r.id}-${i}`} className={ROI_CLASS[r.kind]}>
              <rect x={X(r.x)} y={Y(r.y)} width={X(r.w)} height={Y(r.h)} fill="none" stroke="black" strokeOpacity={0.5} strokeWidth={4} />
              <rect
                x={X(r.x)}
                y={Y(r.y)}
                width={X(r.w)}
                height={Y(r.h)}
                fill="currentColor"
                fillOpacity={0.08}
                stroke="currentColor"
                strokeWidth={2}
                {...(editable && !drawing
                  ? {
                      role: "button",
                      tabIndex: 0,
                      "aria-label": t("handleRoi", { name: r.name || r.id, x: pct(r.x), y: pct(r.y) }),
                      onPointerDown: grab({ kind: "roi", i, size: false }),
                      onKeyDown: keys({ kind: "roi", i, size: false }),
                      className: "cursor-move outline-none focus-visible:stroke-[4]",
                    }
                  : {})}
              />
              <text x={X(r.x) + 4} y={Math.max(14, Y(r.y) - 5)} fontSize={12} fill="currentColor" stroke="black" strokeWidth={3} strokeOpacity={0.6} paintOrder="stroke" className="font-medium">
                {r.name || r.id}
              </text>
            </g>
          ))}
          {editable && !drawing && bl && (
            <>
              {handle({ kind: "base", handle: "start" }, t("handleStart", { x: pct(bl.x0), y: pct(bl.y0) }), X(bl.x0), Y(bl.y0))}
              {handle({ kind: "base", handle: "end" }, t("handleEnd", { x: pct(bl.x1), y: pct(bl.y1) }), X(bl.x1), Y(bl.y1))}
            </>
          )}
          {editable && !drawing && body.rois.map((r, i) => <g key={`h${i}`}>{handle({ kind: "roi", i, size: true }, t("handleRoiSize", { name: r.name || r.id, w: pct(r.w), h: pct(r.h) }), X(r.x + r.w), Y(r.y + r.h))}</g>)}
          {box && <rect x={X(box.x)} y={Y(box.y)} width={X(box.w)} height={Y(box.h)} fill="none" className="stroke-accent" strokeWidth={2} strokeDasharray="4 3" />}
        </svg>
      )}
    </div>
  );
}

export function OverlayLegend({ profiles }: { profiles: number }) {
  const t = useT(domeMessages);
  const item = "inline-flex items-center gap-1.5";
  return (
    <ul className="flex flex-wrap gap-x-[var(--d-gap)] gap-y-1 text-xs text-fg-muted">
      <li className={item}>
        <svg width={22} height={10} aria-hidden>
          <line x1={1} x2={21} y1={5} y2={5} className="stroke-accent" strokeWidth={2.5} strokeDasharray="6 3" />
        </svg>
        {t("legendBaseline")}
      </li>
      <li className={item}>
        <span aria-hidden className="inline-block h-2.5 w-5 rounded-sm bg-accent/20" />
        {t("legendSearch")}
      </li>
      <li className={item}>
        <span aria-hidden className="inline-block size-3 rounded-sm border-2 border-warn" />
        {t("legendRockfall")}
      </li>
      <li className={item}>
        <span aria-hidden className="inline-block size-3 rounded-sm border-2 border-bad" />
        {t("legendIncandescence")}
      </li>
      {profiles > 0 && (
        <li className={item}>
          <svg width={44} height={10} aria-hidden>
            <defs>
              <linearGradient id="dome-age" x1="0" x2="1">
                <stop offset="0" stopColor="var(--color-accent)" stopOpacity={0.2} />
                <stop offset="1" stopColor="var(--color-accent)" stopOpacity={1} />
              </linearGradient>
            </defs>
            <rect x={0} y={3} width={44} height={4} rx={2} fill="url(#dome-age)" />
          </svg>
          {t("legendOld")} → {t("legendNew")}
        </li>
      )}
    </ul>
  );
}
