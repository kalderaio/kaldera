import { useT } from "@openkaldera/app-sdk";
import { Container, Field, Input } from "@openkaldera/ui";
import type { VolcanoDoc } from "../api/volcanoSettings";
import { settingsMessages } from "../messages";
import { AppHead, BandInput, CHANNELS_RE, Num, type Edit } from "./fields";

/** STA/LTA on a made-up event: the ratio rises past "on", the detector triggers, and it ends below "off". */
function TriggerSketch({ on, off, label }: { on: number; off: number; label: string }) {
  const t = useT(settingsMessages);
  const W = 240;
  const H = 72;
  const top = Math.max(on * 1.4, 2);
  const y = (r: number) => H - 6 - (r / top) * (H - 12);
  const curve = Array.from({ length: 61 }, (_, i) => {
    const x = i / 60;
    const r = 1 + (x > 0.25 ? (top * 0.95 - 1) * Math.exp(-((x - 0.25) * 9)) * Math.min(1, (x - 0.25) * 30) : 0) + 0.15 * Math.sin(i * 1.7);
    return `${i ? "L" : "M"}${(x * W).toFixed(1)},${y(r).toFixed(1)}`;
  }).join(" ");
  return (
    <svg role="img" aria-label={label} viewBox={`0 0 ${W} ${H}`} className="h-[72px] w-full max-w-[320px]">
      <line x1={0} x2={W} y1={y(on)} y2={y(on)} stroke="var(--c-bad)" strokeDasharray="4 3" />
      <line x1={0} x2={W} y1={y(off)} y2={y(off)} stroke="var(--c-ok)" strokeDasharray="4 3" />
      <text x={W - 2} y={y(on) - 3} textAnchor="end" fontSize={12} fill="var(--c-bad)">
        {t("triggerOnAt", { v: on })}
      </text>
      <text x={2} y={y(off) - 3} fontSize={12} fill="var(--c-ok)">
        {t("triggerOffAt", { v: off })}
      </text>
      <path d={curve} fill="none" stroke="var(--c-accent)" strokeWidth={1.5} />
    </svg>
  );
}

/** The applications that turn waveforms into events: detector and the machine-learning picker. */
export function Detection({ d, set, disabled }: Edit) {
  const t = useT(settingsMessages);
  const det = d.detector;
  const ml = d.mlpicker;
  const setDet = (p: Partial<NonNullable<VolcanoDoc["detector"]>>) => set((x) => ({ ...x, detector: { enabled: false, ...x.detector, ...p } }));
  const setMl = (p: Partial<NonNullable<VolcanoDoc["mlpicker"]>>) => set((x) => ({ ...x, mlpicker: { enabled: false, ...x.mlpicker, ...p } }));
  const n = d.stations?.length ?? 0;
  return (
    <Container title={t("detectionTitle")} description={t("detectionDescription")}>
      <div className="flex flex-col gap-5">
        <section className="flex flex-col gap-3">
          <AppHead title={t("appDetector")} on={!!det?.enabled} onChange={(v) => setDet({ enabled: v })} disabled={disabled} hint={t("onStations", { n })} />
          {det?.enabled && (
            <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
              <div className="grid grid-cols-2 gap-3">
                <Field label={t("channel")} hint={t("channelListHint")}>
                  <Input
                    value={det.channel ?? ""}
                    placeholder={t("serverDefault")}
                    disabled={disabled}
                    invalid={!!det.channel && !CHANNELS_RE.test(det.channel)}
                    onChange={(e) => setDet({ channel: e.target.value.toUpperCase().replace(/\s/g, "") })}
                  />
                </Field>
                <Num label={t("minStations")} value={det.min_stations} onChange={(v) => setDet({ min_stations: v })} disabled={disabled} step="1" />
                <Num label={t("staS")} value={det.sta_s} onChange={(v) => setDet({ sta_s: v })} disabled={disabled} />
                <Num label={t("ltaS")} value={det.lta_s} onChange={(v) => setDet({ lta_s: v })} disabled={disabled} />
                <Num label={t("triggerOn")} value={det.trigger_on} onChange={(v) => setDet({ trigger_on: v })} disabled={disabled} />
                <Num label={t("triggerOff")} value={det.trigger_off} onChange={(v) => setDet({ trigger_off: v })} disabled={disabled} />
                <Num label={t("mergeS")} hint={t("mergeHint")} value={det.merge_s} onChange={(v) => setDet({ merge_s: v })} disabled={disabled} />
                <Num label={t("splitRatio")} hint={t("splitHint")} value={det.split_ratio} onChange={(v) => setDet({ split_ratio: v })} disabled={disabled} />
              </div>
              <div className="flex min-w-0 flex-col gap-3">
                {det.trigger_on !== undefined && det.trigger_off !== undefined && <TriggerSketch on={det.trigger_on} off={det.trigger_off} label={t("triggerSketch", { on: det.trigger_on, off: det.trigger_off })} />}
                <BandInput label={t("detectorBand")} value={det.band_hz} onChange={(v) => setDet({ band_hz: v })} disabled={disabled} />
              </div>
            </div>
          )}
        </section>
        <section className="flex flex-col gap-3 border-t border-line pt-4">
          <AppHead title={t("appMlpicker")} on={!!ml?.enabled} onChange={(v) => setMl({ enabled: v })} disabled={disabled} hint={t("onStations", { n })} />
          {ml?.enabled && (
            <div className="grid grid-cols-2 gap-3">
              <Field label={t("channels")} hint={t("channelsHint")}>
                <Input value={ml.channels ?? ""} placeholder={t("serverDefault")} disabled={disabled} onChange={(e) => setMl({ channels: e.target.value.toUpperCase() })} />
              </Field>
              <Num label={t("minStations")} value={ml.min_stations} onChange={(v) => setMl({ min_stations: v })} disabled={disabled} step="1" />
            </div>
          )}
        </section>
      </div>
    </Container>
  );
}
