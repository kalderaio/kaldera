/** The asl service's tuning: stations, the search grid drawn around the summit, the amplitude model drawn as decay
 * with distance, site factors, and reduced displacement with its alarm. */
import { Link } from "react-router";
import clsx from "clsx";
import { defineMessages, useT } from "@kalderaio/app-sdk";
import { Container, Field, Input, Select, Toggle } from "@kalderaio/ui";
import type { Band, VolcanoDoc } from "../api/volcanoSettings";

export type Asl = {
  enabled: boolean;
  stations?: string[];
  channel?: string;
  band_hz?: Band;
  window_s?: number;
  step_s?: number;
  lag_s?: number;
  wave?: "surface" | "body";
  q?: number;
  speed_km_s?: number;
  min_stations?: number;
  site_factors?: Record<string, number>;
  grid?: { half_width_km?: number; spacing_m?: number };
  dr?: { enabled?: boolean; alarm_cm2?: number; alarm_minutes?: number };
};

type Props = { d: VolcanoDoc; set: (f: (d: VolcanoDoc) => VolcanoDoc) => void; disabled: boolean };

const within = (v: number | undefined, lo: number, hi: number) => v === undefined || (v >= lo && v <= hi);

/** Grid nodes per side, as the service counts them. */
export const gridSide = (halfKm: number, spacingM: number) => Math.round((2 * halfKm * 1000) / spacingM) + 1;

export function aslInvalid(s: Asl | undefined): string[] {
  if (!s) return [];
  const out: string[] = [];
  const g = s.grid ?? {};
  if (s.band_hz && !(s.band_hz[0] > 0 && s.band_hz[1] > s.band_hz[0])) out.push("asl.band_hz");
  if (!within(s.window_s, 10, 600) || !within(s.step_s, 10, 600)) out.push("asl.window");
  if (!within(s.q, 5, 2000)) out.push("asl.q");
  if (!within(s.speed_km_s, 0.1, 6)) out.push("asl.speed_km_s");
  if (!within(s.min_stations, 3, 50)) out.push("asl.min_stations");
  if (!within(g.half_width_km, 0.5, 50) || !within(g.spacing_m, 10, 5000)) out.push("asl.grid");
  else {
    const side = gridSide(g.half_width_km ?? 6, g.spacing_m ?? 120);
    if (side < 3 || side > 401) out.push("asl.grid");
  }
  if (Object.values(s.site_factors ?? {}).some((f) => !(f >= 0.05 && f <= 20))) out.push("asl.site_factors");
  if (!within(s.dr?.alarm_cm2, 0, 10000) || !within(s.dr?.alarm_minutes, 1, 1440)) out.push("asl.dr");
  return out;
}

function Num({ label, value, onChange, disabled, step = "any", invalid, hint }: { label: string; value: number | undefined; onChange: (v: number | undefined) => void; disabled: boolean; step?: string; invalid?: boolean; hint?: string }) {
  return (
    <Field label={label} hint={hint}>
      <Input type="number" inputMode="decimal" step={step} value={value ?? ""} disabled={disabled} invalid={invalid} onChange={(e) => onChange(e.target.value === "" ? undefined : Number(e.target.value))} />
    </Field>
  );
}

/** Relative amplitude against distance for both spreading laws with this Q, speed and frequency. */
function DecaySketch({ q, speed, f, wave, label }: { q: number; speed: number; f: number; wave: "surface" | "body"; label: string }) {
  const W = 240;
  const H = 80;
  const B = (Math.PI * f) / (q * speed);
  const amp = (r: number, n: number) => Math.exp(-B * (r - 0.5)) / (r / 0.5) ** n;
  const path = (n: number) =>
    Array.from({ length: 61 }, (_, i) => {
      const r = 0.5 + (9.5 * i) / 60;
      const v = Math.max(1e-4, amp(r, n));
      const y = 6 + (-Math.log10(v) / 4) * (H - 22);
      return `${i ? "L" : "M"}${((i / 60) * W).toFixed(1)},${Math.min(H - 16, y).toFixed(1)}`;
    }).join(" ");
  return (
    <svg role="img" aria-label={label} viewBox={`0 0 ${W} ${H}`} className="h-[80px] w-full">
      <path d={path(1)} fill="none" stroke={wave === "body" ? "var(--c-accent)" : "var(--c-fg-subtle)"} strokeWidth={wave === "body" ? 2 : 1} strokeDasharray={wave === "body" ? undefined : "3 2"} />
      <path d={path(0.5)} fill="none" stroke={wave === "surface" ? "var(--c-accent)" : "var(--c-fg-subtle)"} strokeWidth={wave === "surface" ? 2 : 1} strokeDasharray={wave === "surface" ? undefined : "3 2"} />
      <text x={0} y={H - 2} fontSize={12} fill="var(--c-fg-muted)">
        0.5 km
      </text>
      <text x={W} y={H - 2} fontSize={12} fill="var(--c-fg-muted)" textAnchor="end">
        10 km
      </text>
    </svg>
  );
}

/** The grid as a square of nodes around the summit, to scale, with the side and node count. */
function GridSketch({ halfKm, spacingM, label }: { halfKm: number; spacingM: number; label: string }) {
  const S = 80;
  const side = gridSide(halfKm, spacingM);
  const shown = Math.min(side, 21);
  const step = S / Math.max(1, shown - 1);
  return (
    <svg role="img" aria-label={label} viewBox={`-4 -4 ${S + 8} ${S + 8}`} className="size-[88px] shrink-0">
      {Array.from({ length: shown }, (_, i) =>
        Array.from({ length: shown }, (_, j) => <circle key={`${i}-${j}`} cx={i * step} cy={j * step} r={0.9} fill="var(--c-fg-muted)" />),
      )}
      <rect x={0} y={0} width={S} height={S} fill="none" stroke="var(--c-fg-muted)" strokeDasharray="3 2" />
      <path d={`M${S / 2},${S / 2 - 7} l6,10 h-12 z`} fill="var(--c-accent)" />
    </svg>
  );
}

export function AslCard({ d, set, disabled }: Props) {
  const t = useT(aslSettingsMessages);
  const s = d.asl as Asl | undefined;
  const patch = (p: Partial<Asl>) => set((x) => ({ ...x, asl: { enabled: false, dr: { enabled: false }, ...(x.asl as Asl | undefined), ...p } }));
  const volcanoStations = d.stations ?? [];
  const picked = s?.stations?.length ? s.stations : volcanoStations;
  const toggle = (code: string) => {
    const cur = s?.stations?.length ? s.stations : volcanoStations;
    const next = cur.includes(code) ? cur.filter((c) => c !== code) : [...cur, code].sort();
    const factors = Object.fromEntries(Object.entries(s?.site_factors ?? {}).filter(([k]) => next.includes(k)));
    patch({ stations: next, site_factors: factors });
  };
  const g = s?.grid ?? {};
  const dr = s?.dr ?? {};
  const halfKm = g.half_width_km ?? 6;
  const spacing = g.spacing_m ?? 120;
  const side = gridSide(halfKm, spacing);
  const band: Band = s?.band_hz ?? [5, 10];
  const badBand = !(band[0] > 0 && band[1] > band[0]);
  const wave = s?.wave ?? "surface";
  const q = s?.q ?? 50;
  const speed = s?.speed_km_s ?? 1.5;
  const f = Math.sqrt(Math.max(band[0], 0.01) * Math.max(band[1], 0.01));
  const hasSummit = d.location?.summit?.lat != null && d.location?.summit?.lon != null;
  const on = !!s?.enabled || !!s?.dr?.enabled;
  const setGrid = (p: Partial<NonNullable<Asl["grid"]>>) => patch({ grid: { ...s?.grid, ...p } });
  const setDr = (p: Partial<NonNullable<Asl["dr"]>>) => patch({ dr: { ...s?.dr, ...p } });
  const setFactor = (code: string, v: number | undefined) => {
    const next = { ...s?.site_factors };
    if (v === undefined) delete next[code];
    else next[code] = v;
    patch({ site_factors: next });
  };
  return (
    <Container title={t("title")} description={t("description")}>
      <div className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
          <Toggle checked={!!s?.enabled} onChange={(v) => patch({ enabled: v })} disabled={disabled}>
            <span className="font-medium">{t("enabled")}</span>
          </Toggle>
          <Toggle checked={!!s?.dr?.enabled} onChange={(v) => setDr({ enabled: v })} disabled={disabled}>
            <span className="font-medium">{t("drEnabled")}</span>
          </Toggle>
          <span className="ms-auto text-xs text-fg-muted">{t("onStations", { n: picked.length })}</span>
        </div>
        {on && !hasSummit && <p className="text-sm text-bad">{t("needsSummit")}</p>}
        {on && (
          <>
            <fieldset className="min-w-0">
              <legend className="mb-1 text-sm font-medium text-fg">{t("stations")}</legend>
              <div className="flex flex-wrap gap-1.5">
                {volcanoStations.length === 0 && <span className="text-sm text-fg-muted">{t("noStations")}</span>}
                {volcanoStations.map((c) => {
                  const used = picked.includes(c);
                  return (
                    <button
                      key={c}
                      type="button"
                      disabled={disabled}
                      aria-pressed={used}
                      aria-label={used ? t("leave", { code: c }) : t("use", { code: c })}
                      onClick={() => toggle(c)}
                      className={clsx("rounded border px-1.5 py-0.5 font-mono text-xs", used ? "border-accent bg-accent-soft text-fg" : "border-line text-fg-muted hover:text-fg")}
                    >
                      {c}
                    </button>
                  );
                })}
              </div>
              <p className="mt-1 text-xs text-fg-muted">{t("stationsHint")}</p>
            </fieldset>
            <section className="flex flex-col gap-3 border-t border-line pt-4">
              <h3 className="text-sm font-medium text-fg">{t("model")}</h3>
              <div className="grid gap-3 sm:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
                <div className="flex min-w-0 flex-col gap-1">
                  <DecaySketch q={q} speed={speed} f={f} wave={wave} label={t("decaySketch", { q, f: f.toFixed(1), speed })} />
                  <p className="text-xs text-fg-muted">{t("decayRule")}</p>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <Field label={t("wave")}>
                    <Select
                      value={wave}
                      disabled={disabled}
                      options={[
                        { value: "surface", label: t("waveSurface") },
                        { value: "body", label: t("waveBody") },
                      ]}
                      onChange={(e) => patch({ wave: e.target.value as "surface" | "body" })}
                    />
                  </Field>
                  <Num label={t("q")} value={s?.q} onChange={(v) => patch({ q: v })} disabled={disabled} invalid={!within(s?.q, 5, 2000)} />
                  <Num label={t("speed")} value={s?.speed_km_s} onChange={(v) => patch({ speed_km_s: v })} disabled={disabled} invalid={!within(s?.speed_km_s, 0.1, 6)} />
                  <fieldset className="min-w-0">
                    <legend className="mb-1.5 text-xs font-medium text-fg">{t("band")}</legend>
                    <div className="flex items-center gap-1">
                      <Input aria-label={t("bandFrom")} type="number" step="any" value={band[0]} invalid={badBand} disabled={disabled} onChange={(e) => patch({ band_hz: [Number(e.target.value), band[1]] })} />
                      <span aria-hidden className="text-fg-muted">
                        –
                      </span>
                      <Input aria-label={t("bandTo")} type="number" step="any" value={band[1]} invalid={badBand} disabled={disabled} onChange={(e) => patch({ band_hz: [band[0], Number(e.target.value)] })} />
                    </div>
                  </fieldset>
                </div>
              </div>
            </section>
            <section className="flex flex-col gap-3 border-t border-line pt-4">
              <h3 className="text-sm font-medium text-fg">{t("grid")}</h3>
              <div className="flex flex-wrap items-start gap-4">
                <GridSketch halfKm={halfKm} spacingM={spacing} label={t("gridSketch", { width: halfKm * 2, side, nodes: side * side })} />
                <div className="grid min-w-0 flex-1 grid-cols-2 gap-3 sm:grid-cols-3">
                  <Num label={t("halfWidth")} value={g.half_width_km} onChange={(v) => setGrid({ half_width_km: v })} disabled={disabled} invalid={aslInvalid({ enabled: true, grid: g }).length > 0} />
                  <Num label={t("spacing")} value={g.spacing_m} onChange={(v) => setGrid({ spacing_m: v })} disabled={disabled} step="10" invalid={aslInvalid({ enabled: true, grid: g }).length > 0} />
                  <Num label={t("minStations")} value={s?.min_stations} onChange={(v) => patch({ min_stations: v })} disabled={disabled} step="1" invalid={!within(s?.min_stations, 3, 50)} />
                  <Num label={t("window")} value={s?.window_s} onChange={(v) => patch({ window_s: v })} disabled={disabled} step="10" invalid={!within(s?.window_s, 10, 600)} />
                  <Num label={t("step")} value={s?.step_s} onChange={(v) => patch({ step_s: v })} disabled={disabled} step="10" invalid={!within(s?.step_s, 10, 600)} />
                </div>
              </div>
              <p className="text-xs text-fg-muted">{t("gridRule", { side, nodes: side * side })}</p>
            </section>
            <section className="flex flex-col gap-2 border-t border-line pt-4">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h3 className="text-sm font-medium text-fg">{t("siteFactors")}</h3>
                <Link to="/rsam/sources/calibration" className="text-sm text-link hover:underline">
                  {t("calibrate")}
                </Link>
              </div>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                {picked.map((c) => (
                  <Num key={c} label={c} value={s?.site_factors?.[c]} onChange={(v) => setFactor(c, v)} disabled={disabled} invalid={!within(s?.site_factors?.[c], 0.05, 20)} hint={t("factorHint")} />
                ))}
              </div>
            </section>
            <section className="flex flex-col gap-3 border-t border-line pt-4">
              <h3 className="text-sm font-medium text-fg">{t("dr")}</h3>
              <div className="grid grid-cols-2 gap-3">
                <Num label={t("drAlarm")} value={dr.alarm_cm2} onChange={(v) => setDr({ alarm_cm2: v })} disabled={disabled} invalid={!within(dr.alarm_cm2, 0, 10000)} hint={t("drAlarmHint")} />
                <Num label={t("drMinutes")} value={dr.alarm_minutes} onChange={(v) => setDr({ alarm_minutes: v })} disabled={disabled} step="1" invalid={!within(dr.alarm_minutes, 1, 1440)} />
              </div>
              <p className="text-xs text-fg-muted">{t("drRule")}</p>
            </section>
          </>
        )}
      </div>
    </Container>
  );
}

export const aslSettingsMessages = defineMessages("app.settings.asl", {
  en: {
    title: "Seismic sources",
    description: "Amplitude source location: each window's station amplitudes fitted over a grid around the summit, and reduced displacement per station from the distance to that source.",
    enabled: "Source location (ASL)",
    drEnabled: "Reduced displacement",
    onStations: "{n} stations",
    needsSummit: "Set the summit under Location first: it centres the grid and is the vent for reduced displacement.",
    stations: "Stations",
    stationsHint: "Click to use or leave out; empty uses every station of the volcano.",
    noStations: "Pick the volcano's stations first.",
    use: "Use {code}",
    leave: "Leave out {code}",
    model: "Amplitude model",
    decaySketch: "Amplitude against distance from 0.5 to 10 km with Q {q} at {f} Hz and {speed} km/s; the chosen spreading is drawn solid",
    decayRule: "Amplitude falls with geometric spreading (1/√r for surface waves, 1/r for body waves) and with attenuation exp(−π f r / Q β), at the band's centre frequency.",
    wave: "Spreading",
    waveSurface: "Surface waves",
    waveBody: "Body waves",
    q: "Q",
    speed: "Wave speed (km/s)",
    band: "Band (Hz)",
    bandFrom: "Band from (Hz)",
    bandTo: "Band to (Hz)",
    grid: "Grid and windows",
    gridSketch: "A square {width} km wide around the summit, {side} by {side} nodes ({nodes} in all)",
    halfWidth: "Half width (km)",
    spacing: "Spacing (m)",
    minStations: "Least stations",
    window: "Window (s)",
    step: "Step (s)",
    gridRule: "{side} nodes per side, {nodes} in all, at heights from the terrain model (a cone through the summit and stations when there is none). At most 401 per side.",
    siteFactors: "Site factors",
    calibrate: "Calibrate from events",
    factorHint: "Empty is 1",
    dr: "Reduced displacement alarm",
    drAlarm: "Threshold (cm²)",
    drAlarmHint: "0 turns the alarm off",
    drMinutes: "Over (minutes)",
    drRule: "The alarm stands while the network median of reduced displacement stays above the threshold over the minutes set.",
  },
  id: {
    title: "Sumber seismik",
    description: "Lokasi sumber amplitudo: amplitudo stasiun setiap jendela dicocokkan pada grid di sekitar puncak, dan perpindahan tereduksi per stasiun dari jarak ke sumber itu.",
    enabled: "Lokasi sumber (ASL)",
    drEnabled: "Perpindahan tereduksi",
    onStations: "{n} stasiun",
    needsSummit: "Atur puncak di bagian Lokasi terlebih dahulu: puncak menjadi pusat grid dan kawah untuk perpindahan tereduksi.",
    stations: "Stasiun",
    stationsHint: "Klik untuk memakai atau melewatkan; kosong berarti semua stasiun gunung api.",
    noStations: "Pilih stasiun gunung api terlebih dahulu.",
    use: "Pakai {code}",
    leave: "Lewatkan {code}",
    model: "Model amplitudo",
    decaySketch: "Amplitudo terhadap jarak dari 0,5 sampai 10 km dengan Q {q} pada {f} Hz dan {speed} km/s; penyebaran yang dipilih digambar utuh",
    decayRule: "Amplitudo turun karena penyebaran geometris (1/√r untuk gelombang permukaan, 1/r untuk gelombang badan) dan atenuasi exp(−π f r / Q β), pada frekuensi tengah pita.",
    wave: "Penyebaran",
    waveSurface: "Gelombang permukaan",
    waveBody: "Gelombang badan",
    q: "Q",
    speed: "Kecepatan gelombang (km/s)",
    band: "Pita (Hz)",
    bandFrom: "Pita dari (Hz)",
    bandTo: "Pita sampai (Hz)",
    grid: "Grid dan jendela",
    gridSketch: "Persegi selebar {width} km di sekitar puncak, {side} kali {side} simpul ({nodes} seluruhnya)",
    halfWidth: "Setengah lebar (km)",
    spacing: "Jarak simpul (m)",
    minStations: "Stasiun paling sedikit",
    window: "Jendela (s)",
    step: "Langkah (s)",
    gridRule: "{side} simpul per sisi, {nodes} seluruhnya, pada ketinggian dari model medan (kerucut melalui puncak dan stasiun bila tidak ada). Paling banyak 401 per sisi.",
    siteFactors: "Faktor tapak",
    calibrate: "Kalibrasi dari gempa",
    factorHint: "Kosong berarti 1",
    dr: "Alarm perpindahan tereduksi",
    drAlarm: "Ambang (cm²)",
    drAlarmHint: "0 mematikan alarm",
    drMinutes: "Selama (menit)",
    drRule: "Alarm aktif selama median jaringan perpindahan tereduksi tetap di atas ambang sepanjang menit yang diatur.",
  },
});
