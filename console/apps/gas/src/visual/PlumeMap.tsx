import { useId } from "react";
import type { Instrument, InstrumentState, Overview } from "../api/schemas";
import { useGT } from "../shared/frame";
import { bearingText, INSTRUMENT_STATE_COLOR, num, td, useWidth } from "../shared/ui";

const RINGS = [0.5, 2, 5, 10];

export function bearingKm(lon0: number, lat0: number, lon: number, lat: number) {
  const x = (lon - lon0) * 111.32 * Math.cos((lat0 * Math.PI) / 180);
  const y = (lat - lat0) * 110.57;
  return { deg: ((Math.atan2(x, y) * 180) / Math.PI + 360) % 360, km: Math.hypot(x, y) };
}

export function inPlume(deg: number, plumeDeg: number, half = 14) {
  const d = Math.abs((((deg - plumeDeg) % 360) + 540) % 360 - 180);
  return d <= half;
}

/**
 * The plume seen from above: drifting from the crater toward its direction, its strength the flux, with the scanning
 * DOAS instruments (their scan plane across it) and the MultiGAS stations placed where they stand.
 */
export function PlumeMap({ volcano, instruments, overview, selected }: {
  volcano: { name: string; lon: number; lat: number };
  instruments: Instrument[];
  overview: Overview;
  selected?: string | null;
}) {
  const t = useGT();
  const gid = useId().replace(/:/g, "");
  const [ref, cw] = useWidth<HTMLDivElement>();
  const W = Math.max(280, cw || 520);
  const D = Math.min(W, 440);
  const CX = W / 2;
  const C = D / 2;
  const R = D / 2 - 30;
  /** Distances on a square-root scale, so the crater rim and instruments kilometres away both fit; bearings are true. */
  const place = (deg: number, km: number, maxKm: number) => {
    const r = R * Math.sqrt(Math.min(km, maxKm) / maxKm);
    const a = (deg * Math.PI) / 180;
    return { x: CX + r * Math.sin(a), y: C - r * Math.cos(a) };
  };
  const plume = overview.plume;
  const th = overview.thresholds;
  const placed = instruments.map((i) => ({ i, ...bearingKm(volcano.lon, volcano.lat, i.lon, i.lat), st: overview.instruments.find((s) => s.instrument_id === i.id) }));
  const maxKm = Math.max(3, ...placed.map((p) => p.km * 1.15));
  const strength = plume ? Math.min(1, 0.35 + (0.65 * plume.flux_t_d) / Math.max(th.flux_warning_t_d, 1)) : 0;
  const level = overview.alarms.find((a) => a.kind === "so2_flux")?.level;
  const label = plume
    ? t("plumeMapLabel", { volcano: volcano.name, dir: bearingText(plume.direction_deg), speed: num(plume.speed_ms, 1), flux: num(plume.flux_t_d), n: instruments.length })
    : t("plumeMapNoPlume", { volcano: volcano.name, n: instruments.length });
  const wedge = (half: number) => {
    if (!plume) return "";
    const a = place(plume.direction_deg - half, maxKm, maxKm);
    const b = place(plume.direction_deg + half, maxKm, maxKm);
    const a0 = (plume.direction_deg * Math.PI) / 180;
    const n0 = { x: CX - 5 * Math.cos(a0), y: C - 5 * Math.sin(a0) };
    const n1 = { x: CX + 5 * Math.cos(a0), y: C + 5 * Math.sin(a0) };
    return `M${n0.x},${n0.y} L${a.x},${a.y} A${R},${R} 0 0 1 ${b.x},${b.y} L${n1.x},${n1.y} Z`;
  };
  const mid = plume ? place(plume.direction_deg, maxKm * 0.42, maxKm) : null;
  const tip = plume ? place(plume.direction_deg, maxKm * 0.8, maxKm) : null;
  const edge = level ? (level === "warning" ? "var(--c-bad)" : "var(--c-warn)") : "var(--gs-plume-edge)";
  const points = placed.map((p) => place(p.deg, p.km, maxKm));
  type Box = { x0: number; y0: number; x1: number; y1: number };
  const taken: Box[] = [{ x0: CX - 40, y0: C - 28, x1: CX + 40, y1: C + 10 }, ...points.map((p) => ({ x0: p.x - 9, y0: p.y - 9, x1: p.x + 9, y1: p.y + 9 }))];
  const clash = (b: Box) => (b.x0 < 0 || b.x1 > W || b.y0 < 0 || b.y1 > D ? 1e6 : 0)
    + taken.reduce((s, o) => s + Math.max(0, Math.min(b.x1, o.x1) - Math.max(b.x0, o.x0)) * Math.max(0, Math.min(b.y1, o.y1) - Math.max(b.y0, o.y0)), 0);
  const sides = placed.map(({ i }, k) => {
    const p = points[k];
    const w = i.display_name.length * 6.8;
    const dx = p.x - CX;
    const pref = Math.abs(dx) < 24 ? (p.y > C ? "below" : "above") : dx > 0 ? "right" : "left";
    const order = [pref, pref === "left" ? "right" : "left", "above", "below"];
    const box = (s: string): Box => s === "left" ? { x0: p.x - 12 - w, y0: p.y - 8, x1: p.x - 12, y1: p.y + 6 }
      : s === "right" ? { x0: p.x + 12, y0: p.y - 8, x1: p.x + 12 + w, y1: p.y + 6 }
      : s === "above" ? { x0: p.x - w / 2, y0: p.y - 26, x1: p.x + w / 2, y1: p.y - 12 }
      : { x0: p.x - w / 2, y0: p.y + 10, x1: p.x + w / 2, y1: p.y + 24 };
    const side = order.reduce((best, s) => (clash(box(s)) < clash(box(best)) ? s : best), pref);
    if (clash(box(side)) > 0) return null;
    taken.push(box(side));
    return side;
  });
  return (
    <div ref={ref} className="flex flex-col gap-2">
      {plume && (
        <p className="flex flex-wrap items-baseline gap-x-[var(--d-gap-s)] gap-y-1 rounded-md border-s-4 bg-surface-2 px-[min(0.75rem,var(--d-pad))] py-2 text-sm text-fg-muted" style={{ borderColor: edge }}>
          <span className="type-figure text-lg font-semibold text-fg">{td(plume.flux_t_d)}</span>
          <span>{t("plumeToward", { dir: bearingText(plume.direction_deg), speed: num(plume.speed_ms, 1) })}</span>
          <span>{t("plumeHeightAt", { m: num(plume.height_m) })}</span>
        </p>
      )}
    <svg viewBox={`0 0 ${W} ${D}`} width={W} height={D} role="img" aria-label={label} className="block max-w-full">
      <defs>
        <radialGradient id={`${gid}-p`} cx={CX} cy={C} r={R} gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="var(--gs-plume-edge)" stopOpacity={0.75 * strength} />
          <stop offset="1" stopColor="var(--gs-plume-edge)" stopOpacity={0.08} />
        </radialGradient>
      </defs>
      <circle cx={CX} cy={C} r={R} fill="var(--gs-sky)" stroke="var(--c-line)" />
      {RINGS.filter((k) => k < maxKm).map((k) => {
        const r = R * Math.sqrt(k / maxKm);
        return (
          <g key={k}>
            <circle cx={CX} cy={C} r={r} fill="none" stroke="var(--c-line)" strokeDasharray="3 4" />
            <text x={CX + r * 0.72 + 3} y={C - r * 0.72 - 3} fontSize={12} fill="var(--c-fg-subtle)">{t("km", { v: num(k, 1) })}</text>
          </g>
        );
      })}
      {["N", "E", "S", "W"].map((d, i) => {
        const p = place(i * 90, maxKm * 1.13, maxKm);
        return <text key={d} x={p.x} y={p.y + 4} fontSize={12} fontWeight={700} textAnchor="middle" fill="var(--c-fg-muted)">{d}</text>;
      })}
      {plume && (
        <g>
          <path d={wedge(16)} fill={`url(#${gid}-p)`} stroke={edge} strokeWidth={level ? 2 : 1} strokeDasharray={level ? undefined : "4 3"} />
          <path d={wedge(7)} fill="var(--gs-plume)" />
          {tip && mid && (
            <line x1={mid.x} y1={mid.y} x2={tip.x} y2={tip.y} stroke="var(--gs-plume-edge)" strokeWidth={2} markerEnd={`url(#${gid}-a)`} />
          )}
          <marker id={`${gid}-a`} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M0,0 L10,5 L0,10 z" fill="var(--gs-plume-edge)" />
          </marker>
        </g>
      )}
      <g transform={`translate(${CX},${C})`}>
        <path d="M-14,8 L-5,-8 L5,-8 L14,8 Z" fill="var(--gs-ground)" stroke="var(--c-fg-muted)" />
        <ellipse cx={0} cy={-8} rx={5} ry={2} fill="var(--c-fg-muted)" />
        <text y={-14} textAnchor="middle" fontSize={12} fontWeight={600} fill="var(--c-fg)" paintOrder="stroke" stroke="var(--gs-sky)" strokeWidth={3}>{volcano.name}</text>
      </g>
      {placed.map(({ i, deg, st }, k) => {
        const p = points[k];
        const colour = INSTRUMENT_STATE_COLOR[st?.state ?? "offline"];
        const sel = selected === i.id;
        const inside = plume ? inPlume(deg, plume.direction_deg) : false;
        const side = sides[k];
        return (
          <g key={i.id} transform={`translate(${p.x},${p.y})`}>
            {i.kind === "scanning_doas" && i.scan && (
              <g transform={`rotate(${i.scan.plane_bearing_deg})`}>
                <line x1={0} y1={34} x2={0} y2={-34} stroke={colour} strokeWidth={2} strokeDasharray="5 3" />
                <path d="M0,0 L-12,-30 A32,32 0 0 1 12,-30 Z M0,0 L-12,30 A32,32 0 0 0 12,30 Z" fill={colour} opacity={0.18} />
              </g>
            )}
            {i.kind === "multigas" ? (
              <circle r={7} fill={colour} stroke={inside ? "var(--gs-plume-edge)" : "var(--c-surface)"} strokeWidth={inside ? 3 : 2} />
            ) : i.kind === "mobile_doas" ? (
              <rect x={-7} y={-5} width={14} height={10} rx={2} fill={colour} stroke="var(--c-surface)" strokeWidth={2} />
            ) : (
              <path d="M0,-8 L8,7 L-8,7 Z" fill={colour} stroke="var(--c-surface)" strokeWidth={2} />
            )}
            <title>{i.display_name}</title>
            {sel && <circle r={13} fill="none" stroke="var(--c-accent)" strokeWidth={2} />}
            {side && <text x={side === "left" ? -12 : side === "right" ? 12 : 0} y={side === "below" ? 22 : side === "above" ? -14 : 4}
              textAnchor={side === "left" ? "end" : side === "right" ? "start" : "middle"} fontSize={12} fill="var(--c-fg)" paintOrder="stroke" stroke="var(--c-surface)" strokeWidth={3}>
              {i.display_name}
            </text>}
          </g>
        );
      })}
    </svg>
    </div>
  );
}

export function PlumeLegend() {
  const t = useGT();
  const item = (shape: React.ReactNode, text: string) => (
    <li className="flex items-center gap-1.5">
      <svg width={16} height={16} viewBox="-8 -8 16 16" aria-hidden>{shape}</svg>
      {text}
    </li>
  );
  return (
    <ul className="flex flex-wrap gap-x-[var(--d-gap)] gap-y-1 text-xs text-fg-muted">
      {item(<path d="M0,-6 L6,5 L-6,5 Z" fill="var(--c-fg-muted)" />, t("legendDoas"))}
      {item(<circle r={5} fill="var(--c-fg-muted)" />, t("legendMultigas"))}
      {item(<rect x={-6} y={-4} width={12} height={8} rx={2} fill="var(--c-fg-muted)" />, t("legendMobile"))}
      {item(<path d="M-7,6 L0,-6 L7,6 Z" fill="var(--gs-plume)" stroke="var(--gs-plume-edge)" />, t("legendPlume"))}
      {(["ok", "stale", "offline", "night"] as InstrumentState["state"][]).map((s) => (
        <li key={s} className="flex items-center gap-1.5"><span aria-hidden className="size-2.5 rounded-full" style={{ background: INSTRUMENT_STATE_COLOR[s] }} />{t(`is_${s}`)}</li>
      ))}
    </ul>
  );
}
