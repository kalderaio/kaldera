import { formatNumber } from "@openkaldera/app-sdk";
import { useMemo, useRef } from "react";
import type { Scene } from "./api";
import { ageOf, arrowScale, depthColor, depthRange, groundOf, project, sourceRadius, ticks, type P3, type View } from "./geometry";
import type { Layers } from "./layers";
import { StationLabels } from "./StationLabels";
import { useTextScale } from "./useTextScale";
import { useTT } from "../shared/condition";

const W = 960;
const H = 620;
/** Relief is drawn taller than it is, so a cone reads at a glance; the depth scale follows it. */
const EXAGGERATION = 1.5;

/**
 * The volcano as an oblique block: the ground as shaded facets, cut away so what lies beneath shows through, with the
 * hypocentres at depth, the source model as a sphere at its position and depth, the stations on the ground and their
 * velocities as arrows (observed solid, modelled dashed).
 */
export function Scene3D({ scene, layers, azimuth, tilt, onRotate }: { scene: Scene; layers: Layers; azimuth: number; tilt: number; onRotate: (azimuth: number) => void }) {
  const t = useTT();
  const ground = useMemo(() => groundOf(scene), [scene]);
  const { top, bottom } = depthRange(scene);
  const R = ground.radius;
  const scale = Math.min(W / (2.3 * R), H / (R * 1.3 + (top - bottom) * EXAGGERATION));
  const view: View = { azimuth, tilt, scale, cx: W / 2, cy: H * 0.42 + R * Math.sin((tilt * Math.PI) / 180) * scale * 0.15, exaggeration: EXAGGERATION };
  const p = project(view);
  const drag = useRef<{ x: number; az: number } | null>(null);

  const N = 26;
  const facets = useMemo(() => {
    const out: { pts: P3[]; z: number; shade: number }[] = [];
    const step = (2 * R) / N;
    for (let i = 0; i < N; i++) {
      for (let j = 0; j < N; j++) {
        const e0 = -R + i * step;
        const n0 = -R + j * step;
        const c = [
          { e: e0, n: n0 },
          { e: e0 + step, n: n0 },
          { e: e0 + step, n: n0 + step },
          { e: e0, n: n0 + step },
        ];
        if (Math.hypot(e0 + step / 2, n0 + step / 2) > R) continue;
        const pts = c.map((q) => ({ ...q, z: ground.height(q.e, q.n) }));
        const dzdx = (pts[1]!.z - pts[0]!.z + pts[2]!.z - pts[3]!.z) / (2 * step);
        const dzdy = (pts[3]!.z - pts[0]!.z + pts[2]!.z - pts[1]!.z) / (2 * step);
        // Light from the north-west.
        const shade = Math.max(-1, Math.min(1, (-dzdx + dzdy) * 1.6));
        out.push({ pts, z: pts.reduce((s, q) => s + q.z, 0) / 4, shade });
      }
    }
    return out;
  }, [ground, R]);
  const contours = useMemo(() => contourRings(ground.height, R), [ground, R]);
  const sorted = facets
    .map((f) => ({ ...f, depth: f.pts.reduce((s, q) => s + p(q).depth, 0) / 4 }))
    .sort((a, b) => b.depth - a.depth);

  const hypos = layers.hypocentres ? scene.hypocentres.rows : [];
  const vectors = scene.stations.flatMap((s) => [s.observed, s.modelled].filter((v) => v !== null));
  const k = arrowScale(vectors, R * 0.28);
  const src = scene.source;
  const days = Math.max(1, Math.round((Date.parse(scene.hypocentre_window.to) - Date.parse(scene.hypocentre_window.from)) / 86_400_000));
  const below = (h: { e_m: number; n_m: number; elevation_m: number }) => h.elevation_m < ground.height(h.e_m, h.n_m);

  // The block's frame: the ground's edge circle and a depth scale at the back-left corner.
  const ring = Array.from({ length: 73 }, (_, i) => {
    const a = (i / 72) * Math.PI * 2;
    return { e: R * Math.cos(a), n: R * Math.sin(a) };
  });
  const rim = ring.map((q) => p({ ...q, z: ground.height(q.e, q.n) }));
  const base = ring.map((q) => p({ ...q, z: bottom }));
  const azr = (azimuth * Math.PI) / 180;
  const corner = { e: -R * Math.cos(azr) - R * 0.0, n: R * Math.sin(azr) };
  const depthTicks = ticks(bottom, top, 6);

  // Cropped to the block whatever way it is turned, so the drawing fills the width and does not jump while turning.
  const highest = Math.max(top, ground.height(0, 0));
  const st = Math.sin((tilt * Math.PI) / 180);
  const ct = Math.cos((tilt * Math.PI) / 180);
  const box = {
    x: view.cx - R * scale - 56,
    y: view.cy - (R * st + highest * EXAGGERATION * ct) * scale - 34,
    w: 2 * R * scale + 56 + 64,
    h: (2 * R * st + (highest - bottom) * EXAGGERATION * ct) * scale + 34 + 12,
  };
  const [svgRef, textStyle, textScale] = useTextScale(box.w);

  const arrow = (from: P3, v: { ve: number; vn: number; vu: number }, kind: "observed" | "modelled", key: string) => {
    const a = p(from);
    const b = p({ e: from.e + v.ve * k, n: from.n + v.vn * k, z: from.z + v.vu * k });
    return <line key={key} x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke={kind === "observed" ? "var(--c-fg)" : "var(--c-accent)"} strokeWidth={2.2} strokeDasharray={kind === "modelled" ? "5 3" : undefined} markerEnd={`url(#vt-head-${kind})`} />;
  };

  const sourceDraw = () => {
    if (!src || !layers.source) return null;
    const c = p({ e: src.e_m, n: src.n_m, z: src.elevation_m });
    const surf = p({ e: src.e_m, n: src.n_m, z: ground.height(src.e_m, src.n_m) });
    const r = sourceRadius(src.dv_m3_per_yr) * scale;
    const inflating = src.dv_m3_per_yr >= 0;
    return (
      <g>
        <line x1={c.x} y1={c.y} x2={surf.x} y2={surf.y} stroke="var(--c-fg-muted)" strokeDasharray="3 3" />
        <circle cx={c.x} cy={c.y} r={r} fill={inflating ? "url(#vt-source-up)" : "url(#vt-source-down)"} stroke={inflating ? "var(--c-bad)" : "var(--c-info)"} strokeWidth={1.5} />
        <text x={c.x + r + 6} y={c.y + 4} className="fill-fg text-[length:var(--vt-fs,12px)] font-medium">{t("vSourceLabel")}</text>
      </g>
    );
  };

  return (
    <svg
      ref={svgRef}
      style={textStyle}
      viewBox={`${box.x} ${box.y} ${box.w} ${box.h}`}
      role="img"
      aria-label={t("vScene3dLabel", { stations: scene.stations.length, hypocentres: hypos.length })}
      className="mx-auto block h-auto max-h-[38rem] w-full touch-none select-none"
      onPointerDown={(e) => {
        drag.current = { x: e.clientX, az: azimuth };
        (e.target as Element).setPointerCapture?.(e.pointerId);
      }}
      onPointerMove={(e) => {
        if (drag.current) onRotate((((drag.current.az - (e.clientX - drag.current.x) * 0.4) % 360) + 360) % 360);
      }}
      onPointerUp={() => (drag.current = null)}
      onPointerCancel={() => (drag.current = null)}
    >
      <defs>
        <radialGradient id="vt-source-up" cx="35%" cy="35%">
          <stop offset="0%" stopColor="#fecaca" />
          <stop offset="100%" stopColor="var(--c-bad)" stopOpacity={0.85} />
        </radialGradient>
        <radialGradient id="vt-source-down" cx="35%" cy="35%">
          <stop offset="0%" stopColor="#bfdbfe" />
          <stop offset="100%" stopColor="var(--c-info)" stopOpacity={0.85} />
        </radialGradient>
        {(["observed", "modelled"] as const).map((kind) => (
          <marker key={kind} id={`vt-head-${kind}`} viewBox="0 0 10 10" refX={8} refY={5} markerWidth={7} markerHeight={7} orient="auto-start-reverse">
            <path d="M0 0L10 5L0 10z" fill={kind === "observed" ? "var(--c-fg)" : "var(--c-accent)"} />
          </marker>
        ))}
      </defs>

      {/* The block below the ground: its walls and the depth scale. */}
      <path d={`M${base.map((q) => `${q.x},${q.y}`).join("L")}Z`} fill="var(--c-surface-2)" opacity={0.6} stroke="var(--c-line)" />
      {[0, 18, 36, 54].map((i) => (
        <line key={i} x1={rim[i]!.x} y1={rim[i]!.y} x2={base[i]!.x} y2={base[i]!.y} stroke="var(--c-line)" strokeDasharray="2 4" />
      ))}
      {depthTicks.map((z) => {
        const a = p({ ...corner, z });
        return (
          <g key={z}>
            <line x1={a.x - 6} y1={a.y} x2={a.x} y2={a.y} stroke="var(--c-fg-muted)" />
            <text x={a.x - 9} y={a.y + 4} textAnchor="end" className="fill-fg-muted text-[length:var(--vt-fs,12px)] tabular-nums">{t("vKm", { km: formatNumber(z / 1000, { maximumFractionDigits: 1 }) })}</text>
          </g>
        );
      })}

      {/* What lies beneath, drawn before the ground. */}
      {hypos.filter(below).map((h) => {
        const q = p({ e: h.e_m, n: h.n_m, z: h.elevation_m });
        const age = ageOf(h.time, scene.at, days);
        return <circle key={h.id} cx={q.x} cy={q.y} r={h.magnitude !== null ? 2.5 + Math.max(0, h.magnitude) * 2 : 3} fill={depthColor(h.elevation_m, top, bottom)} opacity={0.95 - age * 0.6} />;
      })}
      {sourceDraw()}

      {/* The ground, translucent so the inside shows. */}
      <g opacity={0.78}>
        {sorted.map((f, i) => {
          const pts = f.pts.map((q) => p(q));
          const d = `M${pts.map((q) => `${q.x},${q.y}`).join("L")}Z`;
          return (
            <g key={i}>
              <path d={d} fill="var(--c-surface-2)" stroke="var(--c-line)" strokeWidth={0.6} />
              <path d={d} fill={f.shade > 0 ? "#ffffff" : "#000000"} fillOpacity={Math.abs(f.shade) * 0.32} />
            </g>
          );
        })}
      </g>
      {contours.map((c) => (
        <path key={c.z} d={`M${c.pts.map((q) => { const a = p(q); return `${a.x},${a.y}`; }).join("L")}Z`} fill="none" stroke="var(--c-fg-muted)" strokeOpacity={c.z % 1000 === 0 ? 0.9 : 0.45} strokeWidth={c.z % 1000 === 0 ? 1.2 : 0.8} />
      ))}
      <path d={`M${rim.map((q) => `${q.x},${q.y}`).join("L")}Z`} fill="none" stroke="var(--c-fg-muted)" strokeWidth={1} />

      {/* The summit crater, schematic. */}
      {(() => {
        const z = ground.height(0, 0);
        const ringPts = Array.from({ length: 25 }, (_, i) => p({ e: 260 * Math.cos((i / 24) * Math.PI * 2), n: 260 * Math.sin((i / 24) * Math.PI * 2), z: z - 40 }));
        const s = p({ e: 0, n: 0, z });
        return (
          <g>
            <path d={`M${ringPts.map((q) => `${q.x},${q.y}`).join("L")}Z`} fill="var(--c-warn-soft)" stroke="var(--c-warn)" strokeWidth={1.4} />
            <text x={s.x} y={s.y - 16} textAnchor="middle" className="fill-fg text-[length:var(--vt-fs,12px)] font-semibold">{scene.volcano.display_name}</text>
          </g>
        );
      })()}

      {/* Hypocentres inside the edifice but above where the ground is drawn, and every station and arrow. */}
      {hypos.filter((h) => !below(h)).map((h) => {
        const q = p({ e: h.e_m, n: h.n_m, z: h.elevation_m });
        return <circle key={h.id} cx={q.x} cy={q.y} r={3} fill={depthColor(h.elevation_m, top, bottom)} stroke="var(--c-surface)" strokeWidth={0.8} />;
      })}
      {scene.stations.map((s) => {
        const at: P3 = { e: s.e_m, n: s.n_m, z: s.elevation_m };
        const q = p(at);
        return (
          <g key={s.code}>
            {layers.modelled && s.modelled && arrow(at, s.modelled, "modelled", `${s.code}-m`)}
            {layers.observed && s.observed && arrow(at, s.observed, "observed", `${s.code}-o`)}
            <path d={`M${q.x},${q.y - 9}L${q.x + 7},${q.y + 4}L${q.x - 7},${q.y + 4}Z`} fill="var(--c-teal)" stroke="var(--c-surface)" strokeWidth={1.2}><title>{s.code}</title></path>
          </g>
        );
      })}
      <StationLabels at={scene.stations.map((s) => ({ code: s.code, ...p({ e: s.e_m, n: s.n_m, z: s.elevation_m }) }))} box={box} scale={textScale} />
      <Compass azimuth={azimuth} x={box.x + box.w - 30} y={box.y + 34} label={t("vNorth")} />
    </svg>
  );
}

/** A north arrow that turns with the view. */
export function Compass({ azimuth, x, y, label }: { azimuth: number; x: number; y: number; label: string }) {
  return (
    <g transform={`translate(${x} ${y}) rotate(${-azimuth})`} aria-hidden>
      <circle r={20} fill="var(--c-surface)" stroke="var(--c-line)" />
      <path d="M0 -15L5 3L0 0L-5 3Z" fill="var(--c-bad)" />
      <path d="M0 15L5 -3L0 0L-5 -3Z" fill="var(--c-fg-muted)" />
      <text y={-24} textAnchor="middle" className="fill-fg text-[length:var(--vt-fs,12px)] font-semibold" transform={`rotate(${azimuth} 0 -28)`}>{label}</text>
    </g>
  );
}

/** Contour lines every 500 m, each traced outward from the summit along 72 rays to where the ground first drops below it. */
export function contourRings(height: (e: number, n: number) => number, R: number): { z: number; pts: P3[] }[] {
  const top = height(0, 0);
  const out: { z: number; pts: P3[] }[] = [];
  for (let z = Math.ceil(top / 500) * 500 - 500; z > height(R, 0) && z > 0; z -= 500) {
    const pts: P3[] = [];
    for (let i = 0; i < 72; i++) {
      const a = (i / 72) * Math.PI * 2;
      const at = (r: number) => height(r * Math.cos(a), r * Math.sin(a));
      let lo = 0;
      let hi = R;
      if (at(hi) >= z) break;
      for (let k = 0; k < 24; k++) {
        const mid = (lo + hi) / 2;
        if (at(mid) >= z) lo = mid;
        else hi = mid;
      }
      pts.push({ e: lo * Math.cos(a), n: lo * Math.sin(a), z });
    }
    if (pts.length === 72) out.push({ z, pts });
  }
  return out;
}
