/** Picks: how long they are kept, the associator that groups automatic picks into events (drawn as picks falling
 * inside the tolerance around the predicted P and S arrivals), and how many automatic origins an event keeps. */
import { useT } from "@openkaldera/app-sdk";
import { Container, Field, Input, Toggle } from "@openkaldera/ui";
import type { VolcanoDoc } from "../api/volcanoSettings";
import { settingsMessages } from "../messages";

export type Associator = { enabled: boolean; min_stations?: number; min_p?: number; p_tolerance_s?: number; s_tolerance_s?: number; grid_km?: number; window_s?: number };
export type Picks = { retention_days?: number; associator?: Associator };

type Props = { d: VolcanoDoc; set: (f: (d: VolcanoDoc) => VolcanoDoc) => void; disabled: boolean };

const D = { retention_days: 30, min_stations: 3, min_p: 3, p_tolerance_s: 0.5, s_tolerance_s: 1, grid_km: 1, window_s: 30, max_automatic_origins: 20 };
const within = (v: number | undefined, lo: number, hi: number) => v === undefined || (v >= lo && v <= hi);
const int = (v: number | undefined) => v === undefined || Number.isInteger(v);

/** What the events service would refuse in the picks block and location.max_automatic_origins. */
export function picksInvalid(d: VolcanoDoc): string[] {
  const p = d.picks as Picks | undefined;
  const a = p?.associator;
  const out: string[] = [];
  if (!within(p?.retention_days, 1, 3650) || !int(p?.retention_days)) out.push("picks.retention_days");
  if (a) {
    if (!within(a.min_stations, 2, 50) || !int(a.min_stations)) out.push("picks.associator.min_stations");
    if (!within(a.min_p, 2, 50) || !int(a.min_p) || (a.min_p ?? D.min_p) > (a.min_stations ?? D.min_stations)) out.push("picks.associator.min_p");
    if (a.p_tolerance_s !== undefined && !(a.p_tolerance_s > 0 && a.p_tolerance_s <= 5)) out.push("picks.associator.p_tolerance_s");
    if (a.s_tolerance_s !== undefined && !(a.s_tolerance_s > 0 && a.s_tolerance_s <= 10)) out.push("picks.associator.s_tolerance_s");
    if (!within(a.grid_km, 0.1, 10)) out.push("picks.associator.grid_km");
    if (!within(a.window_s, 5, 600)) out.push("picks.associator.window_s");
    if (a.enabled && (d.stations?.length ?? 0) < (a.min_stations ?? D.min_stations)) out.push("picks.associator.min_stations");
  }
  const mo = d.location?.max_automatic_origins as number | undefined;
  if (!within(mo, 1, 1000) || !int(mo)) out.push("location.max_automatic_origins");
  return [...new Set(out)];
}

function Num({ label, value, onChange, disabled, step = "any", placeholder, invalid, hint }: { label: string; value: number | undefined; onChange: (v: number | undefined) => void; disabled: boolean; step?: string; placeholder?: number; invalid?: boolean; hint?: string }) {
  return (
    <Field label={label} hint={hint}>
      <Input type="number" inputMode="decimal" step={step} value={value ?? ""} placeholder={placeholder === undefined ? undefined : String(placeholder)} disabled={disabled} invalid={invalid} onChange={(e) => onChange(e.target.value === "" ? undefined : Number(e.target.value))} />
    </Field>
  );
}

/** Made-up stations by distance: the predicted P and S arrivals with their tolerances, and picks that fall inside. */
function AssociationSketch({ pTol, sTol, windowS, label }: { pTol: number; sTol: number; windowS: number; label: string }) {
  const W = 320;
  const rows = [1.2, 2.5, 3.6, 5.1, 6.8];
  const rowH = 14;
  const H = rows.length * rowH + 20;
  const tMax = Math.max(windowS, 4);
  const x = (s: number) => 34 + (Math.min(s, tMax) / tMax) * (W - 40);
  const tp = (km: number) => 0.4 + km / 3;
  const ts = (km: number) => 0.4 + (km / 3) * 1.73;
  return (
    <svg role="img" aria-label={label} viewBox={`0 0 ${W} ${H}`} className="h-auto w-full max-w-[360px]">
      {rows.map((km, i) => {
        const y = 4 + i * rowH;
        return (
          <g key={km}>
            <text x={0} y={y + 10} fontSize={12} fill="var(--c-fg-muted)">
              {km} km
            </text>
            <line x1={34} x2={W - 6} y1={y + 7} y2={y + 7} stroke="var(--c-line)" />
            <rect x={x(tp(km) - pTol)} y={y + 1} width={x(tp(km) + pTol) - x(tp(km) - pTol)} height={12} fill="var(--c-accent)" opacity={0.2} />
            <rect x={x(ts(km) - sTol)} y={y + 1} width={x(ts(km) + sTol) - x(ts(km) - sTol)} height={12} fill="var(--c-teal)" opacity={0.2} />
            <line x1={x(tp(km) + pTol * 0.4 * Math.sin(i * 2.1))} x2={x(tp(km) + pTol * 0.4 * Math.sin(i * 2.1))} y1={y + 1} y2={y + 13} stroke="var(--c-accent)" strokeWidth={2} />
            {i % 2 === 0 && <line x1={x(ts(km) + sTol * 0.5 * Math.cos(i))} x2={x(ts(km) + sTol * 0.5 * Math.cos(i))} y1={y + 1} y2={y + 13} stroke="var(--c-teal)" strokeWidth={2} />}
          </g>
        );
      })}
      <text x={34} y={H - 2} fontSize={12} fill="var(--c-fg-muted)">
        0 s
      </text>
      <text x={W - 6} y={H - 2} fontSize={12} fill="var(--c-fg-muted)" textAnchor="end">
        {tMax} s
      </text>
    </svg>
  );
}

export function PicksCard({ d, set, disabled }: Props) {
  const t = useT(settingsMessages);
  const p = d.picks as Picks | undefined;
  const a = p?.associator;
  const bad = picksInvalid(d);
  const setPicks = (q: Partial<Picks>) => set((x) => ({ ...x, picks: { ...(x.picks as Picks | undefined), ...q } }));
  const setAssoc = (q: Partial<Associator>) => set((x) => {
    const cur = x.picks as Picks | undefined;
    return { ...x, picks: { ...cur, associator: { enabled: false, ...cur?.associator, ...q } } };
  });
  const maxOrigins = d.location?.max_automatic_origins as number | undefined;
  const pTol = a?.p_tolerance_s ?? D.p_tolerance_s;
  const sTol = a?.s_tolerance_s ?? D.s_tolerance_s;
  const win = a?.window_s ?? D.window_s;
  return (
    <Container title={t("pkTitle")} description={t("pkDescription")}>
      <div className="flex flex-col gap-4">
        <div className="grid grid-cols-2 gap-3">
          <Num label={t("pkRetention")} hint={t("pkRetentionHint")} value={p?.retention_days} placeholder={D.retention_days} step="1" disabled={disabled} invalid={bad.includes("picks.retention_days")} onChange={(v) => setPicks({ retention_days: v })} />
          <Num
            label={t("pkMaxOrigins")}
            hint={t("pkMaxOriginsHint")}
            value={maxOrigins}
            placeholder={D.max_automatic_origins}
            step="1"
            disabled={disabled}
            invalid={bad.includes("location.max_automatic_origins")}
            onChange={(v) => set((x) => ({ ...x, location: { ...x.location, max_automatic_origins: v } }))}
          />
        </div>
        <section className="flex flex-col gap-3 border-t border-line pt-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Toggle checked={!!a?.enabled} onChange={(v) => setAssoc({ enabled: v })} disabled={disabled}>
              <span className="font-medium">{t("pkAssociator")}</span>
            </Toggle>
            <span className="text-xs text-fg-muted">{t("onStations", { n: d.stations?.length ?? 0 })}</span>
          </div>
          {a?.enabled && (
            <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
              <div className="flex min-w-0 flex-col gap-2">
                <AssociationSketch pTol={pTol} sTol={sTol} windowS={win} label={t("pkSketch", { p: pTol, s: sTol, w: win })} />
                <p className="text-xs text-fg-muted">{t("pkRule", { n: a.min_stations ?? D.min_stations, p: a.min_p ?? D.min_p, w: win, g: a.grid_km ?? D.grid_km })}</p>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <Num label={t("pkMinStations")} value={a.min_stations} placeholder={D.min_stations} step="1" disabled={disabled} invalid={bad.includes("picks.associator.min_stations")} onChange={(v) => setAssoc({ min_stations: v })} />
                <Num label={t("pkMinP")} value={a.min_p} placeholder={D.min_p} step="1" disabled={disabled} invalid={bad.includes("picks.associator.min_p")} onChange={(v) => setAssoc({ min_p: v })} />
                <Num label={t("pkPTol")} value={a.p_tolerance_s} placeholder={D.p_tolerance_s} step="0.1" disabled={disabled} invalid={bad.includes("picks.associator.p_tolerance_s")} onChange={(v) => setAssoc({ p_tolerance_s: v })} />
                <Num label={t("pkSTol")} value={a.s_tolerance_s} placeholder={D.s_tolerance_s} step="0.1" disabled={disabled} invalid={bad.includes("picks.associator.s_tolerance_s")} onChange={(v) => setAssoc({ s_tolerance_s: v })} />
                <Num label={t("pkGrid")} value={a.grid_km} placeholder={D.grid_km} step="0.1" disabled={disabled} invalid={bad.includes("picks.associator.grid_km")} onChange={(v) => setAssoc({ grid_km: v })} />
                <Num label={t("pkWindow")} value={a.window_s} placeholder={D.window_s} step="1" disabled={disabled} invalid={bad.includes("picks.associator.window_s")} onChange={(v) => setAssoc({ window_s: v })} />
              </div>
            </div>
          )}
        </section>
      </div>
    </Container>
  );
}
