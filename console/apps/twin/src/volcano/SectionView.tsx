import { useMemo } from "react";
import { formatNumber } from "@openkaldera/app-sdk";
import type { Scene } from "./api";
import { ageOf, arrowScale, depthColor, depthRange, groundOf, onSection, sourceRadius, ticks } from "./geometry";
import type { Layers } from "./layers";
import { StationLabels } from "./StationLabels";
import { useTextScale } from "./useTextScale";
import { useTT } from "../shared/condition";

const W = 960;
const H = 560;
const M = { l: 64, r: 24, t: 28, b: 44 };

/**
 * A vertical section through the summit along an azimuth: the ground's profile, sea level, the hypocentres within a
 * swath either side projected onto it, the source at its depth with its uncertainty, and each nearby station's
 * velocity in the plane of the section (observed solid, modelled dashed).
 */
export function SectionView({ scene, layers, azimuth, swathKm, ends }: { scene: Scene; layers: Layers; azimuth: number; swathKm: number; ends: { from: string; to: string } }) {
  const t = useTT();
  const [svgRef, textStyle, textScale] = useTextScale(W);
  const ground = useMemo(() => groundOf(scene), [scene]);
  const { top, bottom } = depthRange(scene);
  const R = ground.radius;
  const sx = (W - M.l - M.r) / (2 * R);
  const sz = (H - M.t - M.b) / (top + 400 - bottom);
  const s = Math.min(sx, sz);
  const ox = M.l + (W - M.l - M.r) / 2;
  const x = (along: number) => ox + along * s;
  const y = (z: number) => M.t + (top + 400 - z) * s;
  const zBottom = top + 400 - (H - M.t - M.b) / s;
  const a = (azimuth * Math.PI) / 180;
  const swath = swathKm * 1000;

  const profile = useMemo(() => {
    const pts: string[] = [];
    for (let i = 0; i <= 160; i++) {
      const d = -R + (i / 160) * 2 * R;
      pts.push(`${x(d)},${y(ground.height(d * Math.sin(a), d * Math.cos(a)))}`);
    }
    return pts;
  }, [ground, R, a, s]); // eslint-disable-line react-hooks/exhaustive-deps

  const days = Math.max(1, Math.round((Date.parse(scene.hypocentre_window.to) - Date.parse(scene.hypocentre_window.from)) / 86_400_000));
  const hypos = layers.hypocentres ? scene.hypocentres.rows.map((h) => ({ h, ...onSection(h.e_m, h.n_m, azimuth) })).filter((q) => Math.abs(q.across) <= swath) : [];
  const stations = scene.stations.map((st) => ({ st, ...onSection(st.e_m, st.n_m, azimuth) })).filter((q) => Math.abs(q.across) <= swath && Math.abs(q.along) <= R);
  const k = arrowScale(scene.stations.flatMap((st) => [st.observed, st.modelled].filter((v) => v !== null)), R * 0.18);
  const inPlane = (v: { ve: number; vn: number; vu: number }) => ({ h: v.ve * Math.sin(a) + v.vn * Math.cos(a), u: v.vu });
  const src = scene.source;
  const srcOn = src ? onSection(src.e_m, src.n_m, azimuth) : null;
  const xTicks = ticks(-R / 1000, R / 1000, 8);
  const zTicks = ticks(zBottom / 1000, (top + 400) / 1000, 7);

  return (
    <svg ref={svgRef} style={textStyle} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={t("vSectionLabel", { from: ends.from, to: ends.to, n: hypos.length, swath: swathKm })} className="block h-auto w-full">
      <defs>
        <clipPath id="vt-section-clip">
          <rect x={M.l} y={M.t} width={W - M.l - M.r} height={H - M.t - M.b} />
        </clipPath>
        {(["observed", "modelled"] as const).map((kind) => (
          <marker key={kind} id={`vt-sec-head-${kind}`} viewBox="0 0 10 10" refX={8} refY={5} markerWidth={7} markerHeight={7} orient="auto-start-reverse">
            <path d="M0 0L10 5L0 10z" fill={kind === "observed" ? "var(--c-fg)" : "var(--c-accent)"} />
          </marker>
        ))}
      </defs>
      <g clipPath="url(#vt-section-clip)">
        <path d={`M${profile.join("L")}L${x(R)},${y(zBottom)}L${x(-R)},${y(zBottom)}Z`} fill="var(--c-surface-2)" />
        <line x1={M.l} x2={W - M.r} y1={y(0)} y2={y(0)} stroke="var(--c-info)" strokeDasharray="6 4" opacity={0.7} />
        {zTicks.map((z) => (
          <line key={z} x1={M.l} x2={W - M.r} y1={y(z * 1000)} y2={y(z * 1000)} stroke="var(--c-line)" strokeWidth={0.6} />
        ))}
        <path d={`M${profile.join("L")}`} fill="none" stroke="var(--c-fg-muted)" strokeWidth={2} />
        {hypos.map(({ h, along, across }) => {
          const age = ageOf(h.time, scene.at, days);
          return (
            <circle key={h.id} cx={x(along)} cy={y(h.elevation_m)} r={h.magnitude !== null ? 2.5 + Math.max(0, h.magnitude) * 2 : 3.2} fill={depthColor(h.elevation_m, top, bottom)} opacity={(0.95 - age * 0.55) * (1 - (Math.abs(across) / swath) * 0.4)}>
              <title>{t("vHypoTitle", { depth: formatNumber(h.depth_km, { maximumFractionDigits: 1 }), type: h.type })}</title>
            </circle>
          );
        })}
        {src && srcOn && layers.source && Math.abs(srcOn.across) <= swath * 2 && (
          <g>
            <line x1={x(srcOn.along)} x2={x(srcOn.along)} y1={y(src.elevation_m + src.sigma_depth_m)} y2={y(src.elevation_m - src.sigma_depth_m)} stroke="var(--c-bad)" strokeWidth={1.5} />
            <circle cx={x(srcOn.along)} cy={y(src.elevation_m)} r={Math.max(6, sourceRadius(src.dv_m3_per_yr) * s)} fill="var(--c-bad)" fillOpacity={0.35} stroke="var(--c-bad)" strokeWidth={1.5} />
            <text x={x(srcOn.along) + Math.max(6, sourceRadius(src.dv_m3_per_yr) * s) + 6} y={y(src.elevation_m) + 4} className="fill-fg text-[length:var(--vt-fs,12px)] font-medium">
              {t("vSourceAt", { depth: formatNumber(src.depth_km, { maximumFractionDigits: 1 }) })}
            </text>
          </g>
        )}
        <path d={`M${x(-260)},${y(ground.height(0, 0)) + 2}Q${x(0)},${y(ground.height(0, 0)) + 22} ${x(260)},${y(ground.height(0, 0)) + 2}`} fill="var(--c-warn-soft)" stroke="var(--c-warn)" strokeWidth={1.4} />
        {stations.map(({ st, along }) => {
          const z = st.elevation_m;
          const px = x(along);
          const py = y(z);
          const line = (v: { ve: number; vn: number; vu: number } | null, kind: "observed" | "modelled") => {
            if (!v || !layers[kind]) return null;
            const d = inPlane(v);
            return <line x1={px} y1={py} x2={px + d.h * k * s} y2={py - d.u * k * s} stroke={kind === "observed" ? "var(--c-fg)" : "var(--c-accent)"} strokeWidth={2.2} strokeDasharray={kind === "modelled" ? "5 3" : undefined} markerEnd={`url(#vt-sec-head-${kind})`} />;
          };
          return (
            <g key={st.code}>
              {line(st.modelled, "modelled")}
              {line(st.observed, "observed")}
              <path d={`M${px},${py - 10}L${px + 7},${py + 2}L${px - 7},${py + 2}Z`} fill="var(--c-teal)" stroke="var(--c-surface)" strokeWidth={1.2}><title>{st.code}</title></path>
            </g>
          );
        })}
        <StationLabels at={stations.map(({ st, along }) => ({ code: st.code, x: x(along), y: y(st.elevation_m) }))} box={{ x: 0, y: 0, w: W, h: H }} scale={textScale} />
      </g>
      <text x={x(0)} y={y(ground.height(0, 0)) - 12} textAnchor="middle" className="fill-fg text-[length:var(--vt-fs,12px)] font-semibold">{scene.volcano.display_name}</text>
      <rect x={M.l} y={M.t} width={W - M.l - M.r} height={H - M.t - M.b} fill="none" stroke="var(--c-line)" />
      {xTicks.map((v) => (
        <text key={v} x={x(v * 1000)} y={H - M.b + 18} textAnchor="middle" className="fill-fg-muted text-[length:var(--vt-fs,12px)] tabular-nums">{formatNumber(v)}</text>
      ))}
      <text x={M.l} y={H - 8} className="fill-fg text-[length:var(--vt-fs,12px)] font-semibold">{ends.from}</text>
      <text x={W - M.r} y={H - 8} textAnchor="end" className="fill-fg text-[length:var(--vt-fs,12px)] font-semibold">{ends.to}</text>
      <text x={x(0)} y={H - 8} textAnchor="middle" className="fill-fg-muted text-[length:var(--vt-fs,12px)]">{t("vDistanceKm")}</text>
      {zTicks.map((z) => (
        <text key={z} x={M.l - 8} y={y(z * 1000) + 4} textAnchor="end" className="fill-fg-muted text-[length:var(--vt-fs,12px)] tabular-nums">{formatNumber(z)}</text>
      ))}
      <text x={14} y={M.t + (H - M.t - M.b) / 2} transform={`rotate(-90 14 ${M.t + (H - M.t - M.b) / 2})`} textAnchor="middle" className="fill-fg-muted text-[length:var(--vt-fs,12px)]">{t("vKmAsl")}</text>
      <text x={W - M.r - 6} y={y(0) - 6} textAnchor="end" className="fill-info text-[length:var(--vt-fs,12px)]">{t("vSeaLevel")}</text>
    </svg>
  );
}
