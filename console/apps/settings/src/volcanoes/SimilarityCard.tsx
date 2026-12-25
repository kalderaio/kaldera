/** The similarity service's tuning: reference stations, the correlation window drawn on a waveform, the linkage
 * threshold, template matching and the family-rate alarm drawn as bars against its threshold. */
import clsx from "clsx";
import { useT } from "@kalderaio/app-sdk";
import { Container, Field, Input, Select, Toggle } from "@kalderaio/ui";
import type { Band, Similarity, VolcanoDoc } from "../api/volcanoSettings";
import { settingsMessages } from "../messages";

const CHANNEL_RE = /^[A-Z0-9]{3}$/;

type Props = { d: VolcanoDoc; set: (f: (d: VolcanoDoc) => VolcanoDoc) => void; disabled: boolean };

export function similarityInvalid(s: Similarity | undefined): string[] {
  if (!s) return [];
  const out: string[] = [];
  if (s.channel && !CHANNEL_RE.test(s.channel)) out.push("similarity.channel");
  if (s.band_hz && !(s.band_hz[0] > 0 && s.band_hz[1] > s.band_hz[0])) out.push("similarity.band_hz");
  if (s.cc_threshold !== undefined && !(s.cc_threshold >= 0.5 && s.cc_threshold <= 0.99)) out.push("similarity.cc_threshold");
  if (s.max_lag_s !== undefined && !(s.max_lag_s > 0 && s.max_lag_s <= 5)) out.push("similarity.max_lag_s");
  if ((s.pre_s ?? 0) + (s.post_s ?? 0) > 30) out.push("similarity.window");
  return out;
}

function Num({ label, value, onChange, disabled, step = "any" }: { label: string; value: number | undefined; onChange: (v: number | undefined) => void; disabled: boolean; step?: string }) {
  return (
    <Field label={label}>
      <Input type="number" inputMode="decimal" step={step} value={value ?? ""} disabled={disabled} onChange={(e) => onChange(e.target.value === "" ? undefined : Number(e.target.value))} />
    </Field>
  );
}

/** A made-up event with its phase, the correlation window around it and the shifts allowed. */
function WindowSketch({ pre, post, lag, phase, label }: { pre: number; post: number; lag: number; phase: string; label: string }) {
  const W = 320;
  const H = 76;
  const t0 = -Math.max(pre + lag + 1, 2);
  const t1 = post + lag + 2;
  const x = (t: number) => ((t - t0) / (t1 - t0)) * W;
  const mid = 34;
  const wave = Array.from({ length: 241 }, (_, i) => {
    const t = t0 + ((t1 - t0) * i) / 240;
    const env = t < 0 ? 0.05 : Math.exp(-t / Math.max(post * 0.6, 0.8)) * Math.min(1, t * 12);
    const v = env * Math.sin(t * 19 + Math.sin(t * 7) * 2) + 0.04 * Math.sin(i * 2.3);
    return `${i ? "L" : "M"}${x(t).toFixed(1)},${(mid - v * 26).toFixed(1)}`;
  }).join(" ");
  return (
    <svg role="img" aria-label={label} viewBox={`0 0 ${W} ${H}`} className="h-[76px] w-full">
      <rect x={x(-pre - lag)} y={4} width={x(post + lag) - x(-pre - lag)} height={60} fill="var(--c-accent)" opacity={0.08} />
      <rect x={x(-pre)} y={4} width={x(post) - x(-pre)} height={60} fill="var(--c-accent)" opacity={0.18} />
      <path d={wave} fill="none" stroke="var(--c-fg)" strokeWidth={1} />
      <line x1={x(0)} x2={x(0)} y1={2} y2={66} stroke="var(--c-bad)" strokeWidth={1.5} />
      <text x={x(0) + 3} y={14} fontSize={12} fill="var(--c-bad)">
        {phase}
      </text>
      <text x={x(-pre)} y={H - 1} fontSize={12} fill="var(--c-fg-muted)" textAnchor="middle">
        −{pre} s
      </text>
      <text x={x(post)} y={H - 1} fontSize={12} fill="var(--c-fg-muted)" textAnchor="middle">
        +{post} s
      </text>
    </svg>
  );
}

/** A quiet baseline and a recent window above the alarm threshold. */
function AlarmSketch({ baseline, threshold }: { baseline: number; threshold: number }) {
  const W = 200;
  const H = 60;
  const top = Math.max(threshold * 1.35, 1);
  const y = (v: number) => H - 4 - (v / top) * (H - 10);
  const bars = Array.from({ length: 11 }, (_, i) => (i === 10 ? threshold * 1.2 : Math.max(0, baseline * (0.6 + 0.8 * Math.abs(Math.sin(i * 1.9))))));
  const bw = W / bars.length;
  return (
    <svg aria-hidden viewBox={`0 0 ${W} ${H}`} className="h-[60px] w-full max-w-[240px]">
      {bars.map((v, i) => (
        <rect key={i} x={i * bw + 2} y={y(v)} width={bw - 4} height={H - 4 - y(v)} fill={i === bars.length - 1 ? "var(--c-warn)" : "var(--c-fg-muted)"} opacity={i === bars.length - 1 ? 1 : 0.45} />
      ))}
      <line x1={0} x2={W} y1={y(threshold)} y2={y(threshold)} stroke="var(--c-warn)" strokeDasharray="4 3" />
    </svg>
  );
}

export function SimilarityCard({ d, set, disabled }: Props) {
  const t = useT(settingsMessages);
  const s = d.similarity;
  const patch = (p: Partial<Similarity>) => set((x) => ({ ...x, similarity: { enabled: false, ...x.similarity, ...p } }));
  const volcanoStations = d.stations ?? [];
  const picked = new Set(s?.stations ?? []);
  const toggle = (code: string) => {
    const cur = s?.stations ?? [];
    patch({ stations: cur.includes(code) ? cur.filter((c) => c !== code) : [...cur, code].sort() });
  };
  const pre = s?.pre_s ?? 0.5;
  const post = s?.post_s ?? 4;
  const lag = s?.max_lag_s ?? 0.5;
  const phase = s?.phase ?? "P";
  const minSt = s?.min_stations ?? 2;
  const cc = s?.cc_threshold ?? 0.8;
  const m = s?.match ?? {};
  const a = s?.alarm ?? {};
  const setMatch = (p: Partial<NonNullable<Similarity["match"]>>) => patch({ match: { ...s?.match, ...p } });
  const setAlarm = (p: Partial<NonNullable<Similarity["alarm"]>>) => patch({ alarm: { ...s?.alarm, ...p } });
  const minEv = a.min_events ?? 5;
  const factor = a.factor ?? 4;
  const winH = a.window_h ?? 6;
  const baseDays = a.baseline_days ?? 7;
  const band: Band = s?.band_hz ?? [2, 10];
  const badBand = !(band[0] > 0 && band[1] > band[0]);
  return (
    <Container title={t("simTitle")} description={t("simDescription")}>
      <div className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Toggle checked={!!s?.enabled} onChange={(v) => patch({ enabled: v })} disabled={disabled}>
            <span className="font-medium">{t("appSimilarity")}</span>
          </Toggle>
          <span className="text-xs text-fg-muted">{t("onStations", { n: picked.size || volcanoStations.length })}</span>
        </div>
        {s?.enabled && (
          <>
            <fieldset className="min-w-0">
              <legend className="mb-1 text-sm font-medium text-fg">{t("simStations")}</legend>
              <div className="flex flex-wrap gap-1.5">
                {volcanoStations.length === 0 && <span className="text-sm text-fg-muted">{t("noStationsPicked")}</span>}
                {volcanoStations.map((c) => {
                  const on = picked.has(c);
                  return (
                    <button
                      key={c}
                      type="button"
                      disabled={disabled}
                      aria-pressed={on}
                      aria-label={on ? t("simLeave", { code: c }) : t("simUse", { code: c })}
                      onClick={() => toggle(c)}
                      className={clsx("rounded border px-1.5 py-0.5 font-mono text-xs", on ? "border-accent bg-accent-soft text-fg" : "border-line text-fg-muted hover:text-fg")}
                    >
                      {c}
                    </button>
                  );
                })}
              </div>
              <p className="mt-1 text-xs text-fg-muted">{t("simStationsHint")}</p>
            </fieldset>
            <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
              <div className="flex min-w-0 flex-col gap-2">
                <WindowSketch pre={pre} post={post} lag={lag} phase={phase} label={t("simWindowSketch", { pre, post, phase, lag })} />
                <p className="text-xs text-fg-muted">{t("simLinkRule", { n: minSt, cc })}</p>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <Field label={t("channel")}>
                  <Input value={s.channel ?? ""} placeholder={t("serverDefault")} disabled={disabled} invalid={!!s.channel && !CHANNEL_RE.test(s.channel)} onChange={(e) => patch({ channel: e.target.value.toUpperCase() })} />
                </Field>
                <Field label={t("simPhase")}>
                  <Select
                    value={phase}
                    disabled={disabled}
                    options={[
                      { value: "P", label: "P" },
                      { value: "S", label: "S" },
                    ]}
                    onChange={(e) => patch({ phase: e.target.value as "P" | "S" })}
                  />
                </Field>
                <Num label={t("simPreS")} value={s.pre_s} onChange={(v) => patch({ pre_s: v })} disabled={disabled} />
                <Num label={t("simPostS")} value={s.post_s} onChange={(v) => patch({ post_s: v })} disabled={disabled} />
              </div>
            </div>
            <div className="grid grid-cols-2 items-end gap-3 sm:grid-cols-3 lg:grid-cols-5 xl:grid-cols-3 min-[112.5rem]:grid-cols-5">
              <fieldset className="col-span-2 min-w-0 sm:col-span-1 lg:col-span-1">
                <legend className="mb-1.5 text-xs font-medium text-fg">{t("simBand")}</legend>
                <div className="flex items-center gap-1">
                  <Input aria-label={`${t("simBand")} ${t("from")}`} type="number" step="any" value={band[0]} invalid={badBand} disabled={disabled} onChange={(e) => patch({ band_hz: [Number(e.target.value), band[1]] })} />
                  <span aria-hidden className="text-fg-muted">
                    –
                  </span>
                  <Input aria-label={`${t("simBand")} ${t("to")}`} type="number" step="any" value={band[1]} invalid={badBand} disabled={disabled} onChange={(e) => patch({ band_hz: [band[0], Number(e.target.value)] })} />
                  <span className="text-xs text-fg-muted">Hz</span>
                </div>
              </fieldset>
              <Num label={t("simMaxLag")} value={s.max_lag_s} onChange={(v) => patch({ max_lag_s: v })} disabled={disabled} />
              <Num label={t("simThreshold")} value={s.cc_threshold} onChange={(v) => patch({ cc_threshold: v })} disabled={disabled} step="0.01" />
              <Num label={t("simMinStations")} value={s.min_stations} onChange={(v) => patch({ min_stations: v })} disabled={disabled} step="1" />
              <Num label={t("simLookback")} value={s.lookback_days} onChange={(v) => patch({ lookback_days: v })} disabled={disabled} step="1" />
            </div>
            <section className="flex flex-col gap-3 border-t border-line pt-4">
              <h3 className="text-sm font-medium text-fg">{t("simMatch")}</h3>
              <div className="grid grid-cols-3 gap-3">
                <Num label={t("simMad")} value={m.mad_multiplier} onChange={(v) => setMatch({ mad_multiplier: v })} disabled={disabled} />
                <Num label={t("simMatchStations")} value={m.min_stations} onChange={(v) => setMatch({ min_stations: v })} disabled={disabled} step="1" />
                <Num label={t("simMatchLag")} value={m.lag_s} onChange={(v) => setMatch({ lag_s: v })} disabled={disabled} step="1" />
              </div>
            </section>
            <section className="flex flex-col gap-3 border-t border-line pt-4">
              <h3 className="text-sm font-medium text-fg">{t("simAlarm")}</h3>
              <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
                <div className="grid grid-cols-2 gap-3">
                  <Num label={t("simWindowH")} value={a.window_h} onChange={(v) => setAlarm({ window_h: v })} disabled={disabled} />
                  <Num label={t("simBaselineDays")} value={a.baseline_days} onChange={(v) => setAlarm({ baseline_days: v })} disabled={disabled} />
                  <Num label={t("simFactor")} value={a.factor} onChange={(v) => setAlarm({ factor: v })} disabled={disabled} />
                  <Num label={t("simMinEvents")} value={a.min_events} onChange={(v) => setAlarm({ min_events: v })} disabled={disabled} step="1" />
                </div>
                <div className="flex min-w-0 flex-col gap-2">
                  <AlarmSketch baseline={Math.max(minEv / factor, 0.5)} threshold={minEv} />
                  <p className="text-xs text-fg-muted">{t("simAlarmRule", { min: minEv, h: winH, f: factor, d: baseDays })}</p>
                </div>
              </div>
            </section>
          </>
        )}
      </div>
    </Container>
  );
}
