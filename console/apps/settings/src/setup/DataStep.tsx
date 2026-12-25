import { useMemo, useState } from "react";
import { Link } from "react-router";
import { useT } from "@openkaldera/app-sdk";
import { apiErrorText, SeriesChart, useSaveSettingsDoc } from "@openkaldera/sdk";
import { Alert, Button, Toggle, useNow } from "@openkaldera/ui";
import { SETTINGS_BASE } from "../api/volcanoSettings";
import { settingsMessages } from "../messages";
import { DETECTOR_STATIONS, withMonitoring } from "./model";
import type { Setup, StationState } from "./useSetup";

const WINDOW_MS = 5 * 60_000;
const REFRESH_MS = 10_000;

export function DataStep({ setup, station, onDone }: { setup: Setup; station: StationState; onDone: () => void }) {
  const t = useT(settingsMessages);
  const { doc, entry, volcano } = setup;
  const code = `${station.network}.${station.code}`;
  const sending = setup.stations.filter((s) => s.arrived).map((s) => `${s.network}.${s.code}`);
  const count = new Set([...(doc?.stations ?? []), ...sending]).size;
  const [rsam, setRsam] = useState(doc?.rsam?.enabled ?? true);
  const [detector, setDetector] = useState(doc?.detector?.enabled ?? count >= DETECTOR_STATIONS);
  const save = useSaveSettingsDoc(SETTINGS_BASE);
  const tick = Math.floor(useNow() / REFRESH_MS);
  const [start, end] = useMemo(() => [new Date(tick * REFRESH_MS - WINDOW_MS), new Date(tick * REFRESH_MS)], [tick]);
  if (!entry || !doc || !volcano) return null;
  return (
    <div className="flex flex-col gap-5">
      <section>
        <SeriesChart sid={station.vertical.sid} start={start} end={end} label={t("setupWaveform", { station: code, channel: station.vertical.channel })} height={200} />
        <p className="mt-2 text-xs text-fg-muted">
          {t("setupWaveformHint")}{" "}
          <Link to="/live" className="text-link hover:underline">{t("setupOpenLive")}</Link>
        </p>
      </section>
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate({ scope: entry.scope, version: entry.version, doc: withMonitoring(doc, sending, station.vertical.channel, { rsam, detector }), note: t("setupNote") }, { onSuccess: onDone });
        }}
      >
        <h3 className="type-subheading text-fg">{t("setupMonitor", { volcano: volcano.display_name })}</h3>
        <div>
          <Toggle checked={rsam} onChange={setRsam}>{t("setupRsam")}</Toggle>
          <p className="mt-1 text-xs text-fg-muted">{t("setupRsamHint")}</p>
        </div>
        <div>
          <Toggle checked={detector} onChange={setDetector}>{t("setupDetector")}</Toggle>
          <p className="mt-1 text-xs text-fg-muted">{t(count < DETECTOR_STATIONS ? "setupDetectorFew" : "setupDetectorHint", { count, needed: DETECTOR_STATIONS })}</p>
        </div>
        {save.isError && <Alert type="error" header={t("setupFailed")}>{apiErrorText(save.error)}</Alert>}
        <div>
          <Button type="submit" variant="primary" disabled={!rsam && !detector} disabledReason={rsam || detector ? undefined : t("setupNeedOne")} loading={save.isPending}>
            {t("setupSwitchOn")}
          </Button>
        </div>
      </form>
    </div>
  );
}
