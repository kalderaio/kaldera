import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router";
import { formatNumber, formatSeconds } from "@openkaldera/app-sdk";
import { ChannelBuffer, openLive, resumeBackfill, StripDecimator, type LiveStatus, type StreamInfo } from "@openkaldera/sdk";
import { Card, CardHeader, FillHeight, LiveStrip, type LiveStripHandle } from "@openkaldera/ui";
import type { Station } from "./model";
import { useET } from "./shared";

const SECONDS = 600;
const AXIS = 28;

export function Shaking({ picks, pending, tz }: { picks: { station: Station; stream: StreamInfo }[]; pending: boolean; tz: string }) {
  const t = useET();
  const buffers = useRef(new Map<string, ChannelBuffer>());
  const handles = useRef(new Map<string, LiveStripHandle>());
  const [status, setStatus] = useState<LiveStatus>({ state: "connecting" });
  const [now, setNow] = useState(() => Date.now());
  const sids = picks.map((p) => p.stream.sid);
  const key = [...sids].sort().join(",");

  useEffect(() => {
    if (!key) return;
    const set = key.split(",");
    const map = buffers.current;
    for (const sid of [...map.keys()]) if (!set.includes(sid)) map.delete(sid);
    const ac = new AbortController();
    void openLive({
      sids: set,
      initialBackfill: SECONDS,
      resumeBackfill: () => {
        const ends = set.map((s) => map.get(s)?.end ?? null);
        return ends.some((e) => e === null) ? SECONDS : resumeBackfill(Math.min(...(ends as number[])), Date.now() / 1000, SECONDS);
      },
      onRecord: (r) => {
        let b = map.get(r.sid);
        if (!b || b.rate !== r.sample_rate) map.set(r.sid, (b = new ChannelBuffer(r.sample_rate, SECONDS)));
        b.append(Date.parse(r.start) / 1000, r.samples);
      },
      onLost: () => map.forEach((b) => b.markGap()),
      onStatus: setStatus,
      signal: ac.signal,
    });
    return () => ac.abort();
  }, [key]);

  // Ten minutes across a few hundred pixels moves about a pixel a second: drawing more often would only cost battery.
  useEffect(() => {
    if (!key) return;
    const decimators = new WeakMap<ChannelBuffer, StripDecimator>();
    const draw = () => {
      const end = Date.now() / 1000;
      for (const [sid, b] of buffers.current) {
        b.trimBefore(end - SECONDS - 1);
        const h = handles.current.get(sid);
        if (!h?.visible()) continue;
        let d = decimators.get(b);
        if (!d) decimators.set(b, (d = new StripDecimator()));
        h.draw(d.update(b, end - SECONDS, end, h.columns()), end - SECONDS, end);
      }
      setNow(Date.now());
    };
    const timer = setInterval(draw, 1000);
    return () => clearInterval(timer);
  }, [key]);

  const onHandle = useMemo(
    () => new Map((key ? key.split(",") : []).map((sid) => [sid, (h: LiveStripHandle | null) => void (h ? handles.current.set(sid, h) : handles.current.delete(sid))])),
    [key],
  );
  const problem =
    status.state === "reconnecting" ? t("liveReconnecting") : status.state === "error" ? (status.status === 403 ? t("liveDenied") : t("liveError", { message: status.message || String(status.status) })) : status.state === "connecting" ? t("liveConnecting") : "";
  return (
    <Card className={`flex flex-col ${picks.length > 2 ? "lg:flex-[3_1_0px]" : "lg:flex-[2_1_0px]"}`}>
      <CardHeader title={t("shaking")} actions={<Link to={liveLink(picks)} className="text-sm text-link hover:underline">{t("openLive")}</Link>} />
      {picks.length === 0 ? (
        <p className="px-4 py-3 text-sm text-fg-muted">{pending ? t("loading") : t("shakingNone")}</p>
      ) : (
        <>
          <p role="status" className="px-4 pt-2 text-sm text-warn empty:hidden">{problem}</p>
          <ul className="flex flex-col divide-y divide-line lg:flex-1">
            {picks.map(({ station, stream }, i) => {
              const axis = i === picks.length - 1 ? AXIS : 0;
              const end = buffers.current.get(stream.sid)?.end ?? null;
              const id = `shaking-${i}`;
              return (
                <li key={stream.sid} style={{ flexBasis: axis }} className="flex min-h-min grow items-center gap-3 px-4 py-1">
                  <div className="w-32 shrink-0">
                    <p className="text-sm font-semibold text-fg">{station.code}</p>
                    <p className="text-xs text-fg-muted">{station.km === null ? t("vertical") : t("kmVertical", { km: formatNumber(station.km, { maximumFractionDigits: 1 }) })}</p>
                    <p id={id} className="text-xs tabular-nums text-fg-muted">{end === null ? t("stripEmpty") : t("stripBehind", { time: formatSeconds(Math.max(0, Math.round(now / 1000 - end))) })}</p>
                  </div>
                  <div className="flex min-w-0 flex-1 flex-col self-stretch">
                    <FillHeight fallback={72 + axis} min={56 + axis}>
                      {(height) => <LiveStrip label={t("stripLabel", { station: station.code })} describedBy={id} height={height - axis} compact timeZone={tz} showTimeAxis={axis > 0} onHandle={onHandle.get(stream.sid)!} />}
                    </FillHeight>
                  </div>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </Card>
  );
}

const liveLink = (picks: { stream: StreamInfo }[]) =>
  picks.length ? `/live?ch=${picks.map(({ stream: s }) => [s.network, s.station, s.location, s.channel].map(encodeURIComponent).join(".")).join(",")}&window=10` : "/live";
