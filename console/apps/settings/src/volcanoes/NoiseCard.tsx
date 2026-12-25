/** The forecasting tools' ambient-noise tuning: the station pairs drawn as a network, the correlation band and lag,
 * the coda window drawn on a correlation, and the stretching windows. */
import { useState } from "react";
import { Link } from "react-router";
import { Plus, X } from "lucide-react";
import { useT } from "@openkaldera/app-sdk";
import { Button, Container, Field, Input, Select, Toggle } from "@openkaldera/ui";
import type { Band, VolcanoDoc } from "../api/volcanoSettings";
import { settingsMessages } from "../messages";

export type Noise = {
  enabled: boolean;
  pairs?: string[];
  channel?: string;
  band_hz?: Band;
  max_lag_s?: number;
  coda_s?: Band;
  stack_days?: number;
  reference_days?: number;
  max_stretch?: number;
  lookback_days?: number;
};

const CHANNEL_RE = /^[A-Z0-9]{3}$/;
const D = { band_hz: [0.5, 2] as Band, max_lag_s: 30, coda_s: [5, 25] as Band };

type Props = { d: VolcanoDoc; set: (f: (d: VolcanoDoc) => VolcanoDoc) => void; disabled: boolean };

const within = (v: number | undefined, lo: number, hi: number) => v === undefined || (v >= lo && v <= hi);

/** What the events service would refuse in the noise block. */
export function noiseInvalid(n: Noise | undefined, stations: string[]): string[] {
  if (!n) return [];
  const out: string[] = [];
  const lag = n.max_lag_s ?? D.max_lag_s;
  if (n.channel && !CHANNEL_RE.test(n.channel)) out.push("noise.channel");
  if (n.band_hz && !(n.band_hz[0] >= 0.05 && n.band_hz[1] > n.band_hz[0] && n.band_hz[1] <= 10)) out.push("noise.band_hz");
  if (!within(n.max_lag_s, 5, 300)) out.push("noise.max_lag_s");
  if (n.coda_s && !(n.coda_s[0] >= 0 && n.coda_s[1] > n.coda_s[0] && n.coda_s[1] <= lag)) out.push("noise.coda_s");
  if (!within(n.stack_days, 1, 60)) out.push("noise.stack_days");
  if (!within(n.reference_days, 0, 365)) out.push("noise.reference_days");
  if (!within(n.max_stretch, 0.001, 0.1)) out.push("noise.max_stretch");
  if (!within(n.lookback_days, 1, 365)) out.push("noise.lookback_days");
  if ((n.pairs ?? []).some((p) => p.split("-").some((s) => !stations.includes(s)))) out.push("noise.pairs");
  if (n.enabled && !(n.pairs ?? []).length) out.push("noise.pairs");
  return [...new Set(out)];
}

const MAX_ON_RING = 14;

/** Pairs as chords between stations on a ring, autocorrelations as loops. */
function PairNetwork({ stations: all, pairs, label }: { stations: string[]; pairs: string[]; label: string }) {
  const W = 260;
  const H = 180;
  const cx = W / 2;
  const cy = H / 2 + 4;
  const r = Math.min(W, H) / 2 - 30;
  const used = new Set(pairs.flatMap((p) => p.split("-")));
  const stations = all.length > MAX_ON_RING ? all.filter((s) => used.has(s)) : all;
  const pos = new Map(stations.map((s, i) => {
    const a = (i / Math.max(stations.length, 1)) * Math.PI * 2 - Math.PI / 2;
    return [s, { x: cx + r * Math.cos(a), y: cy + r * Math.sin(a), a }];
  }));
  return (
    <svg role="img" aria-label={label} viewBox={`0 0 ${W} ${H}`} className="h-[180px] w-full max-w-[320px]">
      {pairs.map((p) => {
        const [a, b] = p.split("-");
        const A = pos.get(a!);
        if (!A) return null;
        if (!b) {
          const lx = A.x + 14 * Math.cos(A.a);
          const ly = A.y + 14 * Math.sin(A.a);
          return <circle key={p} cx={lx} cy={ly} r={10} fill="none" stroke="var(--c-teal)" strokeWidth={2} />;
        }
        const B = pos.get(b);
        return B ? <line key={p} x1={A.x} y1={A.y} x2={B.x} y2={B.y} stroke="var(--c-accent)" strokeWidth={2} opacity={0.8} /> : null;
      })}
      {stations.map((s) => {
        const P = pos.get(s)!;
        const out = Math.cos(P.a) >= 0;
        return (
          <g key={s}>
            <circle cx={P.x} cy={P.y} r={5} fill={used.has(s) ? "var(--c-fg)" : "var(--c-surface)"} stroke="var(--c-fg-muted)" strokeWidth={1.5} />
            <title>{s}</title>
            {stations.length <= MAX_ON_RING && <text x={P.x + (out ? 30 : -30)} y={P.y + 4} fontSize={12} textAnchor={out ? "start" : "end"} fill="var(--c-fg-muted)">
              {s.split(".")[1] ?? s}
            </text>}
          </g>
        );
      })}
    </svg>
  );
}

/** A made-up correlation over ± lag with the coda window shaded on both sides. */
function CodaSketch({ lag, coda, label }: { lag: number; coda: Band; label: string }) {
  const W = 320;
  const H = 70;
  const x = (s: number) => ((s + lag) / (2 * lag)) * W;
  const mid = 32;
  const path = Array.from({ length: 321 }, (_, i) => {
    const s = -lag + (2 * lag * i) / 320;
    const v = Math.exp(-Math.abs(s) / Math.max(lag / 4, 1)) * Math.cos(s * 6) * (Math.abs(s) < 0.5 ? 1 : 0.8);
    return `${i ? "L" : "M"}${x(s).toFixed(1)},${(mid - v * 26).toFixed(1)}`;
  }).join(" ");
  return (
    <svg role="img" aria-label={label} viewBox={`0 0 ${W} ${H}`} className="h-[70px] w-full">
      {[-1, 1].map((k) => (
        <rect key={k} x={Math.min(x(k * coda[0]), x(k * coda[1]))} y={4} width={Math.abs(x(coda[1]) - x(coda[0]))} height={56} fill="var(--c-accent)" opacity={0.15} />
      ))}
      <line x1={x(0)} x2={x(0)} y1={2} y2={62} stroke="var(--c-line)" />
      <path d={path} fill="none" stroke="var(--c-fg)" strokeWidth={1} />
      <text x={2} y={H - 1} fontSize={12} fill="var(--c-fg-muted)">
        −{lag} s
      </text>
      <text x={W - 2} y={H - 1} fontSize={12} textAnchor="end" fill="var(--c-fg-muted)">
        +{lag} s
      </text>
    </svg>
  );
}

function Num({ label, value, onChange, disabled, step = "any", placeholder }: { label: string; value: number | undefined; onChange: (v: number | undefined) => void; disabled: boolean; step?: string; placeholder?: number }) {
  return (
    <Field label={label}>
      <Input type="number" inputMode="decimal" step={step} value={value ?? ""} placeholder={placeholder === undefined ? undefined : String(placeholder)} disabled={disabled} onChange={(e) => onChange(e.target.value === "" ? undefined : Number(e.target.value))} />
    </Field>
  );
}

function Pair2({ label, value, fallback, onChange, disabled, invalid, unit }: { label: string; value: Band | undefined; fallback: Band; onChange: (v: Band) => void; disabled: boolean; invalid: boolean; unit: string }) {
  const t = useT(settingsMessages);
  const v = value ?? fallback;
  return (
    <fieldset className="min-w-0">
      <legend className="mb-1.5 text-xs font-medium text-fg">{label}</legend>
      <div className="flex items-center gap-1">
        <Input aria-label={`${label} ${t("from")}`} type="number" step="any" value={v[0]} invalid={invalid} disabled={disabled} onChange={(e) => onChange([Number(e.target.value), v[1]])} />
        <span aria-hidden className="text-fg-muted">
          –
        </span>
        <Input aria-label={`${label} ${t("to")}`} type="number" step="any" value={v[1]} invalid={invalid} disabled={disabled} onChange={(e) => onChange([v[0], Number(e.target.value)])} />
        <span className="text-xs text-fg-muted">{unit}</span>
      </div>
    </fieldset>
  );
}

export function NoiseCard({ d, set, disabled }: Props) {
  const t = useT(settingsMessages);
  const n = d.noise as Noise | undefined;
  const patch = (p: Partial<Noise>) => set((x) => ({ ...x, noise: { enabled: false, ...(x.noise as Noise | undefined), ...p } }));
  const stations = d.stations ?? [];
  const pairs = n?.pairs ?? [];
  const [a, setA] = useState("");
  const [b, setB] = useState("");
  const A = a || stations[0] || "";
  const candidate = !A ? "" : !b ? A : [A, b].sort().join("-");
  const exists = pairs.includes(candidate);
  const bad = noiseInvalid(n, stations);
  const lag = n?.max_lag_s ?? D.max_lag_s;
  const coda = n?.coda_s ?? D.coda_s;
  return (
    <Container title={t("nzTitle")} description={t("nzDescription")}>
      <div className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Toggle checked={!!n?.enabled} onChange={(v) => patch({ enabled: v })} disabled={disabled}>
            <span className="font-medium">{t("nzEnabled")}</span>
          </Toggle>
          <span className="flex items-center gap-3 text-xs text-fg-muted">
            {t("nzPairsCount", { n: pairs.length })}
            {n?.enabled && (
              <Link to="/forecast/dvv" className="text-link hover:underline">
                {t("nzOpenDvv")}
              </Link>
            )}
          </span>
        </div>
        {n?.enabled && (
          <>
            <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
              <PairNetwork stations={stations} pairs={pairs} label={t("nzNetwork", { pairs: pairs.join(", ") || t("nzNoPairs") })} />
              <fieldset className="flex min-w-0 flex-col gap-2">
                <legend className="mb-1 text-sm font-medium text-fg">{t("nzPairs")}</legend>
                {stations.length === 0 ? (
                  <p className="text-sm text-fg-muted">{t("nzNoStations")}</p>
                ) : (
                  <div className="grid grid-cols-2 items-end gap-2">
                    <Field label={t("nzStationA")}>
                      <Select value={A} disabled={disabled} onChange={(e) => setA(e.target.value)} options={stations.map((s) => ({ value: s, label: s }))} />
                    </Field>
                    <Field label={t("nzStationB")}>
                      <Select value={b} disabled={disabled} onChange={(e) => setB(e.target.value)} options={[{ value: "", label: t("nzItself") }, ...stations.filter((s) => s !== A).map((s) => ({ value: s, label: s }))]} />
                    </Field>
                    <Button size="sm" className="col-span-2 justify-self-start" disabled={disabled || !candidate || exists} disabledReason={exists ? t("nzPairExists") : undefined} onClick={() => patch({ pairs: [...pairs, candidate].sort() })}>
                      <Plus aria-hidden className="size-4" />
                      {t("nzAddPair")}
                    </Button>
                  </div>
                )}
                <ul className="flex max-h-48 flex-wrap content-start gap-1.5 overflow-y-auto">
                  {pairs.map((p) => (
                    <li key={p} className={`flex items-center gap-1 rounded border px-1.5 py-0.5 font-mono text-xs ${p.split("-").every((s) => stations.includes(s)) ? "border-line text-fg" : "border-bad text-bad"}`}>
                      {p}
                      <button type="button" disabled={disabled} aria-label={t("nzRemovePair", { pair: p })} onClick={() => patch({ pairs: pairs.filter((x) => x !== p) })} className="rounded text-fg-muted hover:text-fg disabled:opacity-50">
                        <X aria-hidden className="size-3.5" />
                      </button>
                    </li>
                  ))}
                </ul>
              </fieldset>
            </div>
            <div className="grid grid-cols-2 items-end gap-3 sm:grid-cols-3">
              <Field label={t("channel")}>
                <Input value={n.channel ?? ""} placeholder="HHZ" disabled={disabled} invalid={!!n.channel && !CHANNEL_RE.test(n.channel)} onChange={(e) => patch({ channel: e.target.value.toUpperCase() || undefined })} />
              </Field>
              <div className="col-span-2 sm:col-span-1">
                <Pair2 label={t("nzBand")} value={n.band_hz} fallback={D.band_hz} unit="Hz" disabled={disabled} invalid={bad.includes("noise.band_hz")} onChange={(v) => patch({ band_hz: v })} />
              </div>
              <Num label={t("nzMaxLag")} value={n.max_lag_s} placeholder={D.max_lag_s} disabled={disabled} onChange={(v) => patch({ max_lag_s: v })} />
            </div>
            <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
              <div className="flex min-w-0 flex-col gap-1">
                <CodaSketch lag={lag > 0 ? lag : D.max_lag_s} coda={coda} label={t("nzSketch", { lag, a: coda[0], b: coda[1] })} />
                <p className="text-xs text-fg-muted">{t("nzSketchNote")}</p>
              </div>
              <Pair2 label={t("nzCoda")} value={n.coda_s} fallback={D.coda_s} unit="s" disabled={disabled} invalid={bad.includes("noise.coda_s")} onChange={(v) => patch({ coda_s: v })} />
            </div>
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              <Num label={t("nzStackDays")} value={n.stack_days} placeholder={5} step="1" disabled={disabled} onChange={(v) => patch({ stack_days: v })} />
              <Num label={t("nzReferenceDays")} value={n.reference_days} placeholder={0} step="1" disabled={disabled} onChange={(v) => patch({ reference_days: v })} />
              <Num label={t("nzMaxStretch")} value={n.max_stretch} placeholder={0.02} step="0.001" disabled={disabled} onChange={(v) => patch({ max_stretch: v })} />
              <Num label={t("nzLookbackDays")} value={n.lookback_days} placeholder={30} step="1" disabled={disabled} onChange={(v) => patch({ lookback_days: v })} />
            </div>
          </>
        )}
      </div>
    </Container>
  );
}
