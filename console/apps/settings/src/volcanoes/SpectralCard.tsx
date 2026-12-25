import { useT } from "@openkaldera/app-sdk";
import { Container, Field, Input } from "@openkaldera/ui";
import { logBands, type VolcanoDoc } from "../api/volcanoSettings";
import { settingsMessages } from "../messages";
import { AppHead, BandInput, CHANNELS_RE, Num, type Edit } from "./fields";
import { BandAxis } from "./visuals";

const SSAM_TONE = "color-mix(in srgb, var(--c-accent) 55%, transparent)";

/** RSAM and the spectral products, with their bands on one logarithmic frequency axis. */
export function Spectral({ d, set, disabled }: Edit) {
  const t = useT(settingsMessages);
  const sp = d.spectral;
  const rs = d.rsam;
  const setSp = (p: Partial<NonNullable<VolcanoDoc["spectral"]>>) => set((x) => ({ ...x, spectral: { enabled: false, ...x.spectral, ...p } }));
  const setRs = (p: Partial<NonNullable<VolcanoDoc["rsam"]>>) => set((x) => ({ ...x, rsam: { enabled: false, ...x.rsam, ...p } }));
  const ssam = sp?.ssam;
  const rows = [
    ssam && ssam.low_hz > 0 && ssam.high_hz > ssam.low_hz && ssam.bands >= 1 && ssam.bands <= 16
      ? { label: "SSAM", bands: logBands(ssam.low_hz, ssam.high_hz, ssam.bands).map((b, i) => ({ band: b, tone: i % 2 ? SSAM_TONE : "var(--c-accent)", name: `SSAM ${i + 1}` })) }
      : null,
    sp?.fi
      ? {
          label: t("frequencyIndex"),
          bands: [
            { band: sp.fi.lower, tone: "var(--c-info)", name: t("fiLower") },
            { band: sp.fi.upper, tone: "var(--c-warn)", name: t("fiUpper") },
          ],
        }
      : null,
    sp?.dsar
      ? {
          label: "DSAR",
          bands: [
            { band: sp.dsar.numerator, tone: "var(--c-warn)", name: t("dsarNumerator") },
            { band: sp.dsar.denominator, tone: "var(--c-info)", name: t("dsarDenominator") },
          ],
        }
      : null,
  ].filter((r): r is NonNullable<typeof r> => !!r && r.bands.every((b) => b.band[0] > 0 && b.band[1] > b.band[0]));
  const n = d.stations?.length ?? 0;
  return (
    <Container title={t("spectralTitle")} description={t("spectralDescription")}>
      <div className="flex flex-col gap-5">
        <section className="flex flex-col gap-3">
          <AppHead title={t("appRsam")} on={!!rs?.enabled} onChange={(v) => setRs({ enabled: v })} disabled={disabled} hint={t("onStations", { n })} />
          {rs?.enabled && (
            <div className="grid grid-cols-2 items-start gap-3 sm:grid-cols-3 lg:grid-cols-5 xl:grid-cols-3 min-[112.5rem]:grid-cols-5">
              <Field label={t("inputChannel")} hint={t("channelListHint")}>
                <Input
                  value={rs.input_channel ?? ""}
                  placeholder={t("serverDefault")}
                  disabled={disabled}
                  invalid={!!rs.input_channel && !CHANNELS_RE.test(rs.input_channel)}
                  onChange={(e) => setRs({ input_channel: e.target.value.toUpperCase().replace(/\s/g, "") })}
                />
              </Field>
              <Num label={t("lagS")} hint={t("lagHint")} value={rs.lag_s} onChange={(v) => setRs({ lag_s: v })} disabled={disabled} step="1" />
            </div>
          )}
        </section>
        <section className="flex flex-col gap-3 border-t border-line pt-4">
          <AppHead title={t("appSpectral")} on={!!sp?.enabled} onChange={(v) => setSp({ enabled: v })} disabled={disabled} hint={t("onStations", { n })} />
          {sp?.enabled && (
            <>
              {rows.length > 0 ? <BandAxis rows={rows} label={t("bandsAxis")} /> : <p className="text-sm text-fg-muted">{t("bandsAfterSave")}</p>}
              <div className="grid grid-cols-2 items-start gap-3 sm:grid-cols-3 lg:grid-cols-5 xl:grid-cols-3 min-[112.5rem]:grid-cols-5">
                <Field label={t("inputChannel")} hint={t("channelListHint")}>
                  <Input
                    value={sp.input_channel ?? ""}
                    placeholder={t("serverDefault")}
                    disabled={disabled}
                    invalid={!!sp.input_channel && !CHANNELS_RE.test(sp.input_channel)}
                    onChange={(e) => setSp({ input_channel: e.target.value.toUpperCase().replace(/\s/g, "") })}
                  />
                </Field>
                <Num label={t("lagS")} hint={t("lagHint")} value={sp.lag_s} onChange={(v) => setSp({ lag_s: v })} disabled={disabled} step="1" />
                {ssam && (
                  <>
                    <Num label={t("ssamLow")} value={ssam.low_hz} onChange={(v) => setSp({ ssam: { ...ssam, low_hz: v ?? 0 } })} disabled={disabled} />
                    <Num label={t("ssamHigh")} value={ssam.high_hz} onChange={(v) => setSp({ ssam: { ...ssam, high_hz: v ?? 0 } })} disabled={disabled} />
                    <Num label={t("ssamBands")} hint={t("ssamBandsHint")} value={ssam.bands} onChange={(v) => setSp({ ssam: { ...ssam, bands: v ?? 0 } })} disabled={disabled} step="1" />
                  </>
                )}
              </div>
              {sp.fi && sp.dsar && (
                <div className="grid gap-3 md:grid-cols-2">
                  <BandInput label={t("fiLower")} value={sp.fi.lower} onChange={(v) => setSp({ fi: { ...sp.fi!, lower: v } })} disabled={disabled} />
                  <BandInput label={t("fiUpper")} value={sp.fi.upper} onChange={(v) => setSp({ fi: { ...sp.fi!, upper: v } })} disabled={disabled} />
                  <BandInput label={t("dsarNumerator")} value={sp.dsar.numerator} onChange={(v) => setSp({ dsar: { ...sp.dsar!, numerator: v } })} disabled={disabled} />
                  <BandInput label={t("dsarDenominator")} value={sp.dsar.denominator} onChange={(v) => setSp({ dsar: { ...sp.dsar!, denominator: v } })} disabled={disabled} />
                </div>
              )}
            </>
          )}
        </section>
      </div>
    </Container>
  );
}
