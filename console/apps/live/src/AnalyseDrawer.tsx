/** "Analyse" on a live channel: the analysis workbench over the window just shown, from the archive. */
import { useMemo, useState, type RefObject } from "react";
import { useT } from "@openkaldera/app-sdk";
import { getToken, shortLabel, useStationContext, type Channel } from "@openkaldera/sdk";
import { Drawer } from "@openkaldera/ui";
import { cacheNamespace, netStaOf, WaveClient, Workbench } from "@openkaldera/wavecharts";
import { liveMessages } from "./messages";

let client: WaveClient | null = null;
let clientNs: string | null = null;

/** One chart data worker for the app, per signed-in person. */
function waveClient(): WaveClient {
  const token = getToken();
  const ns = token ? cacheNamespace(token) : null;
  if (client && clientNs !== ns) {
    client.dispose();
    client = null;
  }
  client ??= new WaveClient({ token: getToken, cacheNamespace: ns });
  clientNs = ns;
  return client;
}

const MIN_MS = 2 * 60_000;

export function AnalyseDrawer({
  sid,
  channels,
  minutes,
  timeZone,
  onClose,
  returnFocus,
}: {
  sid: string | null;
  channels: Channel[];
  minutes: number;
  timeZone: string;
  onClose: () => void;
  returnFocus?: RefObject<HTMLElement | null>;
}) {
  const t = useT(liveMessages);
  const [chosen, setChosen] = useState<string | null>(null);
  const current = chosen ?? sid;
  // The window is fixed when the drawer opens: the archive holds it while the live view keeps scrolling.
  const range = useMemo(() => {
    const end = Math.floor(Date.now() / 1000) * 1000;
    return { start: end - Math.max(MIN_MS, minutes * 60_000), end };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sid, minutes]);
  const ctx = useStationContext(current ? netStaOf(current) : null);
  const list = useMemo(() => {
    if (!current) return [];
    const station = channels.find((c) => c.sid === current)?.stationKey;
    return channels.filter((c) => c.stationKey === station && (c.kind === "waveform" || c.kind === "scalar") && c.sample_rate >= 10).map((c) => ({ sid: c.sid, label: shortLabel(c) }));
  }, [channels, current]);

  return (
    <Drawer
      open={!!sid}
      title={t("analyseTitle")}
      description={current ? t("analyseDescription", { channel: list.find((c) => c.sid === current)?.label ?? current }) : undefined}
      onClose={() => {
        setChosen(null);
        onClose();
      }}
      returnFocus={returnFocus}
      width="min(1120px, 100vw)"
    >
      {current && (
        <Workbench
          client={waveClient()}
          timeZone={timeZone}
          channels={list.length ? list : [{ sid: current, label: current }]}
          available={channels.map((c) => c.sid)}
          sid={current}
          onSid={setChosen}
          range={range}
          fi={ctx.fi}
          places={ctx.places}
        />
      )}
    </Drawer>
  );
}
