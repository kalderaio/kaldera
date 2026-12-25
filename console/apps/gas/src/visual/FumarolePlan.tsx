import type { Fumarole } from "../api/schemas";
import { useGT } from "../shared/frame";
import { num, TEMP_STOPS, tempColor, useWidth } from "../shared/ui";

/**
 * The fumarole field as a plan: each vent where it lies, coloured by the temperature measured at it, the fields drawn
 * around their vents, the summit, a scale bar and north.
 */
export function FumarolePlan({ fumaroles, temps, summit, selected }: {
  fumaroles: Fumarole[];
  temps: Record<string, number | null>;
  summit: { lon: number; lat: number };
  selected?: string | null;
}) {
  const t = useGT();
  const [ref, w] = useWidth<HTMLElement>();
  const W = Math.max(280, w || 520);
  const H = Math.min(380, Math.max(300, W * 0.65));
  const lat0 = summit.lat;
  const toM = (lon: number, lat: number) => ({ x: (lon - summit.lon) * 111320 * Math.cos((lat0 * Math.PI) / 180), y: (lat - summit.lat) * 110570 });
  const pts = fumaroles.map((f) => ({ f, ...toM(f.lon, f.lat) }));
  const ext = Math.max(80, ...pts.map((p) => Math.max(Math.abs(p.x), Math.abs(p.y)))) * 1.25;
  const s = Math.min(W, H) / 2 / ext;
  const sx = (x: number) => W / 2 + x * s;
  const sy = (y: number) => H / 2 - y * s;
  const fields = [...new Set(fumaroles.map((f) => f.field).filter(Boolean))];
  const bar = [20, 50, 100, 200, 500].find((m) => m * s > 60) ?? 500;
  const hot = pts.filter((p) => temps[p.f.id] !== null && temps[p.f.id] !== undefined).sort((a, b) => (temps[b.f.id] ?? 0) - (temps[a.f.id] ?? 0))[0];
  const label = t("planLabel", { n: fumaroles.length, hottest: hot ? hot.f.display_name : "—", temp: hot ? num(temps[hot.f.id] ?? 0) : "—" });
  return (
    <figure ref={ref} className="m-0 flex flex-col gap-2">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={label} className="block w-full rounded-lg bg-surface-2">
        {fields.map((name) => {
          const fp = pts.filter((p) => p.f.field === name);
          const cx = fp.reduce((a, p) => a + p.x, 0) / fp.length;
          const cy = fp.reduce((a, p) => a + p.y, 0) / fp.length;
          const rx = Math.max(30, ...fp.map((p) => Math.abs(p.x - cx))) * s + 26;
          const ry = Math.max(30, ...fp.map((p) => Math.abs(p.y - cy))) * s + 26;
          return (
            <g key={name}>
              <ellipse cx={sx(cx)} cy={sy(cy)} rx={rx} ry={ry} fill="var(--gs-plume)" stroke="var(--c-line)" />
              <text x={sx(cx)} y={sy(cy) - ry - 6} textAnchor="middle" fontSize={12} fill="var(--c-fg-muted)">{name}</text>
            </g>
          );
        })}
        <g transform={`translate(${sx(0)},${sy(0)})`}>
          <circle r={5} fill="none" stroke="var(--c-fg-muted)" strokeWidth={2} />
          <path d="M-3,0 H3 M0,-3 V3" stroke="var(--c-fg-muted)" />
          <text x={8} y={4} fontSize={12} fill="var(--c-fg-muted)">{t("summit")}</text>
        </g>
        {pts.map(({ f, x, y }) => {
          const temp = temps[f.id] ?? null;
          const sel = selected === f.id;
          return (
            <g key={f.id} transform={`translate(${sx(x)},${sy(y)})`}>
              {sel && <circle r={17} fill="none" stroke="var(--c-accent)" strokeWidth={2.5} />}
              <circle r={11} fill={tempColor(temp)} stroke="var(--c-fg)" strokeWidth={1.5} />
              <text y={4} textAnchor="middle" fontSize={12} fontWeight={700} fill="var(--c-fg)" paintOrder="stroke" stroke="var(--c-surface)" strokeWidth={3}>{f.display_name}</text>
              <text y={27} textAnchor="middle" fontSize={12} fill="var(--c-fg)" paintOrder="stroke" stroke="var(--c-surface)" strokeWidth={3}>{temp === null ? "—" : `${num(temp)} °C`}</text>
            </g>
          );
        })}
        <g transform={`translate(16,${H - 18})`}>
          <line x1={0} x2={bar * s} y1={0} y2={0} stroke="var(--c-fg)" strokeWidth={2} />
          <line x1={0} x2={0} y1={-4} y2={4} stroke="var(--c-fg)" strokeWidth={2} />
          <line x1={bar * s} x2={bar * s} y1={-4} y2={4} stroke="var(--c-fg)" strokeWidth={2} />
          <text x={(bar * s) / 2} y={-6} textAnchor="middle" fontSize={12} fill="var(--c-fg)">{`${bar} m`}</text>
        </g>
        <g transform={`translate(${W - 22},28)`}>
          <path d="M0,-14 L6,4 L0,0 L-6,4 Z" fill="var(--c-fg)" />
          <text y={18} textAnchor="middle" fontSize={12} fontWeight={700} fill="var(--c-fg)">N</text>
        </g>
      </svg>
      <figcaption className="flex flex-wrap items-center gap-2 text-xs text-fg-muted">
        <span>{t("tempScale")}</span>
        {[null, ...TEMP_STOPS.map((x) => x - 1), 600].map((v, i) => (
          <span key={i} className="flex items-center gap-1">
            <span aria-hidden className="size-3 rounded-full border border-line" style={{ background: tempColor(v) }} />
            {v === null ? t("notMeasured") : i === 1 ? "< 100" : i === 6 ? "≥ 500" : `${TEMP_STOPS[i - 2]}–${TEMP_STOPS[i - 1]}`}
          </span>
        ))}
      </figcaption>
    </figure>
  );
}
