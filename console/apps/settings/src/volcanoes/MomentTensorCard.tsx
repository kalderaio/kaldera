/** The moment tensor service's tuning: the stations drawn by distance from the summit against the largest distance,
 * the band, the velocity model and the inversion; manual runs use it too, the switch only starts automatic ones. */
import clsx from "clsx";
import { useT } from "@kalderaio/app-sdk";
import { Container, Field, Input, Select, Toggle } from "@kalderaio/ui";
import { useFdsnStations, type Band, type VolcanoDoc } from "../api/volcanoSettings";
import { settingsMessages } from "../messages";

export type InversionType = "full" | "deviatoric" | "double_couple";

export type MomentTensor = {
  enabled: boolean;
  auto_min_magnitude?: number;
  stations?: string[];
  channels?: string;
  band_hz?: Band;
  model?: string;
  inversion_type?: InversionType;
  min_stations?: number;
  max_distance_km?: number;
  max_time_shift_s?: number;
  window_s?: number;
};

type Props = { d: VolcanoDoc; set: (f: (d: VolcanoDoc) => VolcanoDoc) => void; disabled: boolean };

const CHANNELS_RE = /^[A-Z?*]{2}[A-Z0-9?*]$/;
const D = { auto_min_magnitude: 2.5, channels: "HH?", band_hz: [0.05, 0.5] as Band, min_stations: 3, max_distance_km: 50, max_time_shift_s: 2, window_s: 60 };
const within = (v: number | undefined, lo: number, hi: number) => v === undefined || (v >= lo && v <= hi);

/** The location models a run may use, by name: the location's own first, then the others, then the half-space. */
export function locationModelNames(d: VolcanoDoc): string[] {
  const loc = d.location ?? {};
  const out: string[] = [];
  const add = (m: unknown) => {
    const n = m && typeof m === "object" ? (m as { name?: unknown }).name : undefined;
    if (typeof n === "string" && n && !out.includes(n)) out.push(n);
  };
  add(loc.model);
  if (Array.isArray(loc.models)) loc.models.forEach(add);
  if (loc.vp_km_s) add({ name: "homogeneous" });
  return out;
}

/** What the events service would refuse in the moment_tensor block. */
export function momentTensorInvalid(m: MomentTensor | undefined, d: VolcanoDoc): string[] {
  if (!m) return [];
  const out: string[] = [];
  const stations = d.stations ?? [];
  if (!within(m.auto_min_magnitude, -2, 9)) out.push("moment_tensor.auto_min_magnitude");
  if ((m.stations ?? []).some((s) => !stations.includes(s))) out.push("moment_tensor.stations");
  if (m.channels && !CHANNELS_RE.test(m.channels)) out.push("moment_tensor.channels");
  if (m.band_hz && !(m.band_hz[0] > 0 && m.band_hz[1] > m.band_hz[0] && m.band_hz[1] <= 20)) out.push("moment_tensor.band_hz");
  if (m.model && !locationModelNames(d).includes(m.model)) out.push("moment_tensor.model");
  if (m.inversion_type && !["full", "deviatoric", "double_couple"].includes(m.inversion_type)) out.push("moment_tensor.inversion_type");
  if (!within(m.min_stations, 1, 50)) out.push("moment_tensor.min_stations");
  if (m.max_distance_km !== undefined && !(m.max_distance_km > 0 && m.max_distance_km <= 500)) out.push("moment_tensor.max_distance_km");
  if (!within(m.max_time_shift_s, 0, 10)) out.push("moment_tensor.max_time_shift_s");
  if (!within(m.window_s, 5, 600)) out.push("moment_tensor.window_s");
  if (m.enabled && m.stations?.length && m.stations.length < (m.min_stations ?? D.min_stations)) out.push("moment_tensor.stations");
  return [...new Set(out)];
}

function Num({ label, value, onChange, disabled, step = "any", placeholder, invalid, hint }: { label: string; value: number | undefined; onChange: (v: number | undefined) => void; disabled: boolean; step?: string; placeholder?: number; invalid?: boolean; hint?: string }) {
  return (
    <Field label={label} hint={hint}>
      <Input type="number" inputMode="decimal" step={step} value={value ?? ""} placeholder={placeholder === undefined ? undefined : String(placeholder)} disabled={disabled} invalid={invalid} onChange={(e) => onChange(e.target.value === "" ? undefined : Number(e.target.value))} />
    </Field>
  );
}

type Dot = { code: string; km: number; az: number; used: boolean };

/** The stations around the summit by distance and azimuth, with the largest distance as a ring. */
function DistanceRings({ dots, maxKm, label }: { dots: Dot[]; maxKm: number; label: string }) {
  const S = 180;
  const c = S / 2;
  const outer = Math.max(maxKm, ...dots.map((x) => x.km), 1) * 1.1;
  const r = (km: number) => (km / outer) * (c - 6);
  return (
    <svg role="img" aria-label={label} viewBox={`0 0 ${S} ${S}`} className="size-[180px] shrink-0">
      <circle cx={c} cy={c} r={r(maxKm)} fill="var(--c-accent)" opacity={0.08} stroke="var(--c-accent)" strokeDasharray="4 3" />
      <circle cx={c} cy={c} r={r(maxKm / 2)} fill="none" stroke="var(--c-line)" />
      {dots.map((x) => {
        const a = (x.az * Math.PI) / 180;
        const inside = x.km <= maxKm;
        return (
          <circle
            key={x.code}
            cx={c + r(x.km) * Math.sin(a)}
            cy={c - r(x.km) * Math.cos(a)}
            r={4}
            fill={x.used && inside ? "var(--c-fg)" : "var(--c-surface)"}
            stroke={inside ? "var(--c-fg-muted)" : "var(--c-bad)"}
            strokeWidth={1.5}
          />
        );
      })}
      <path d={`M${c},${c - 7} l6,10 h-12 z`} fill="var(--c-accent)" />
      <text x={c + r(maxKm) * 0.71 + 2} y={c - r(maxKm) * 0.71 - 2} fontSize={12} fill="var(--c-fg-muted)">
        {maxKm} km
      </text>
    </svg>
  );
}

export function MomentTensorCard({ d, set, disabled }: Props) {
  const t = useT(settingsMessages);
  const fdsn = useFdsnStations();
  const m = d.moment_tensor as MomentTensor | undefined;
  const patch = (p: Partial<MomentTensor>) => set((x) => ({ ...x, moment_tensor: { enabled: false, ...(x.moment_tensor as MomentTensor | undefined), ...p } }));
  const volcanoStations = d.stations ?? [];
  const chosen = m?.stations ?? [];
  const toggle = (code: string) => patch({ stations: chosen.includes(code) ? chosen.filter((c) => c !== code) : [...chosen, code].sort() });
  const bad = momentTensorInvalid(m, d);
  const band = m?.band_hz ?? D.band_hz;
  const maxKm = m?.max_distance_km ?? D.max_distance_km;
  const models = locationModelNames(d);
  const own = models[0];
  const summit = d.location?.summit;
  const dots: Dot[] = [];
  if (summit?.lat !== undefined && summit.lon !== undefined) {
    const k = Math.cos((summit.lat * Math.PI) / 180);
    for (const s of fdsn.data ?? []) {
      if (!volcanoStations.includes(s.code)) continue;
      const dy = (s.lat - summit.lat) * 111.2;
      const dx = (s.lon - summit.lon) * 111.2 * k;
      dots.push({ code: s.code, km: Math.hypot(dx, dy), az: (Math.atan2(dx, dy) * 180) / Math.PI, used: !chosen.length || chosen.includes(s.code) });
    }
  }
  const inRange = dots.filter((x) => x.used && x.km <= maxKm).length;
  return (
    <Container title={t("mtTitle")} description={t("mtDescription")}>
      <div className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Toggle checked={!!m?.enabled} onChange={(v) => patch({ enabled: v })} disabled={disabled}>
            <span className="font-medium">{t("mtEnabled")}</span>
          </Toggle>
          <span className="text-xs text-fg-muted">{chosen.length ? t("onStations", { n: chosen.length }) : t("mtAllWithin", { km: maxKm })}</span>
        </div>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          <Num
            label={t("mtAutoMin")}
            hint={m?.enabled ? undefined : t("mtAutoMinHint")}
            value={m?.auto_min_magnitude}
            placeholder={D.auto_min_magnitude}
            step="0.1"
            disabled={disabled}
            invalid={bad.includes("moment_tensor.auto_min_magnitude")}
            onChange={(v) => patch({ auto_min_magnitude: v })}
          />
          <Field label={t("mtInversion")}>
            <Select
              value={m?.inversion_type ?? "deviatoric"}
              disabled={disabled}
              options={[
                { value: "deviatoric", label: t("mtDeviatoric") },
                { value: "double_couple", label: t("mtDoubleCouple") },
                { value: "full", label: t("mtFull") },
              ]}
              onChange={(e) => patch({ inversion_type: e.target.value as InversionType })}
            />
          </Field>
          <Field label={t("mtModel")}>
            <Select
              value={m?.model ?? ""}
              disabled={disabled}
              invalid={bad.includes("moment_tensor.model")}
              options={[
                { value: "", label: own ? t("mtModelDefault", { name: own }) : t("mtModelNone") },
                ...models.slice(1).map((n) => ({ value: n, label: n === "homogeneous" ? t("mtHomogeneous") : n })),
                ...(m?.model && !models.includes(m.model) ? [{ value: m.model, label: m.model }] : []),
              ]}
              onChange={(e) => patch({ model: e.target.value })}
            />
          </Field>
        </div>
        <fieldset className="min-w-0">
          <legend className="mb-1 text-sm font-medium text-fg">{t("mtStations")}</legend>
          <div className="flex flex-wrap gap-1.5">
            {volcanoStations.length === 0 && <span className="text-sm text-fg-muted">{t("noStationsPicked")}</span>}
            {volcanoStations.map((c) => {
              const on = chosen.includes(c);
              return (
                <button
                  key={c}
                  type="button"
                  disabled={disabled}
                  aria-pressed={on}
                  aria-label={on ? t("mtLeave", { code: c }) : t("mtUse", { code: c })}
                  onClick={() => toggle(c)}
                  className={clsx("rounded border px-1.5 py-0.5 font-mono text-xs", on ? "border-accent bg-accent-soft text-fg" : "border-line text-fg-muted hover:text-fg")}
                >
                  {c}
                </button>
              );
            })}
          </div>
          <p className={clsx("mt-1 text-xs", bad.includes("moment_tensor.stations") ? "text-bad" : "text-fg-muted")}>{t("mtStationsHint", { n: m?.min_stations ?? D.min_stations })}</p>
        </fieldset>
        <div className="flex flex-wrap items-start gap-4">
          {dots.length > 0 ? (
            <div className="flex flex-col gap-1">
              <DistanceRings dots={dots} maxKm={maxKm > 0 ? maxKm : D.max_distance_km} label={t("mtRings", { km: maxKm, n: inRange })} />
              <p className="max-w-[180px] text-xs text-fg-muted">{t("mtRingsNote", { n: inRange, km: maxKm })}</p>
            </div>
          ) : null}
          <div className="grid min-w-0 flex-1 grid-cols-2 items-end gap-3 sm:grid-cols-3">
            <Field label={t("channels")} hint={t("channelsHint")}>
              <Input value={m?.channels ?? ""} placeholder={D.channels} disabled={disabled} invalid={bad.includes("moment_tensor.channels")} onChange={(e) => patch({ channels: e.target.value.toUpperCase() || undefined })} />
            </Field>
            <fieldset className="col-span-2 min-w-0">
              <legend className="mb-1.5 text-xs font-medium text-fg">{t("mtBand")}</legend>
              <div className="flex items-center gap-1">
                <Input aria-label={`${t("mtBand")} ${t("from")}`} type="number" step="any" value={band[0]} invalid={bad.includes("moment_tensor.band_hz")} disabled={disabled} onChange={(e) => patch({ band_hz: [Number(e.target.value), band[1]] })} />
                <span aria-hidden className="text-fg-muted">
                  –
                </span>
                <Input aria-label={`${t("mtBand")} ${t("to")}`} type="number" step="any" value={band[1]} invalid={bad.includes("moment_tensor.band_hz")} disabled={disabled} onChange={(e) => patch({ band_hz: [band[0], Number(e.target.value)] })} />
                <span className="text-xs text-fg-muted">Hz</span>
              </div>
            </fieldset>
            <Num label={t("mtMinStations")} value={m?.min_stations} placeholder={D.min_stations} step="1" disabled={disabled} invalid={bad.includes("moment_tensor.min_stations")} onChange={(v) => patch({ min_stations: v })} />
            <Num label={t("mtMaxDistance")} value={m?.max_distance_km} placeholder={D.max_distance_km} disabled={disabled} invalid={bad.includes("moment_tensor.max_distance_km")} onChange={(v) => patch({ max_distance_km: v })} />
            <Num label={t("mtMaxShift")} hint={t("mtMaxShiftHint")} value={m?.max_time_shift_s} placeholder={D.max_time_shift_s} step="0.1" disabled={disabled} invalid={bad.includes("moment_tensor.max_time_shift_s")} onChange={(v) => patch({ max_time_shift_s: v })} />
            <Num label={t("mtWindow")} value={m?.window_s} placeholder={D.window_s} step="1" disabled={disabled} invalid={bad.includes("moment_tensor.window_s")} onChange={(v) => patch({ window_s: v })} />
          </div>
        </div>
      </div>
    </Container>
  );
}
