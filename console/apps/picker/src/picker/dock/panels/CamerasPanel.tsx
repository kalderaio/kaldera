import { useMemo, useState } from "react";
import clsx from "clsx";
import { Loader2, Pause, Play, RotateCcw, ShieldOff, Video, VideoOff } from "lucide-react";
import { useT } from "@openkaldera/app-sdk";
import { useLiveFeeds, useMediaStreams } from "@openkaldera/sdk";
import { useNetwork } from "@openkaldera/registry";
import { EmptyState, ErrorState, IconButton, Loading, PanelSection } from "@openkaldera/ui";
import { PANEL_TOP } from "./toolkit";
import { pickerMessages } from "../../../messages";
import { localTime } from "../../../shared/util";
import { dockCameras, type DockCam } from "../cameras";
import type { DockContext } from "../context";
import { MediaImg, useLiveVideo } from "../media";

/** One camera large (live video, else its newest still), the others below as tiles to switch to. */
export function CamerasPanel({ ctx }: { ctx: DockContext }) {
  const t = useT(pickerMessages);
  const feeds = useLiveFeeds();
  const stills = useMediaStreams(["image"]);
  const net = useNetwork();
  const cams = useMemo(
    () => dockCameras(feeds.data?.feeds ?? [], stills.data ?? [], net.data?.sites ?? null, ctx.stations),
    [feeds.data, stills.data, net.data, ctx.stations],
  );
  const [playing, setPlaying] = useState(true);

  if (feeds.isPending && stills.isPending) return <Loading label={t("dockLoading")} />;
  if (feeds.isError && stills.isError) return <ErrorState error={stills.error} onRetry={() => void stills.refetch()} />;
  if (cams.length === 0) return <EmptyState title={t("dockNoCameras")} description={t("dockNoCamerasBody")} />;

  const current = cams.find((c) => c.key === ctx.settings.dockCamera) ?? cams[0]!;
  const others = cams.filter((c) => c !== current);
  return (
    <div className="flex flex-col">
      <div className={PANEL_TOP}>
        <Stage cam={current} on={ctx.active && playing} playing={playing} setPlaying={setPlaying} timeZone={ctx.timeZone} relayDown={!!feeds.data && feeds.data.relay !== "ok"} />
      </div>
      {others.length > 0 && (
        <PanelSection title={t("dockOtherCameras", { count: others.length })} storageKey="picker.dock.cameras.others">
          <ul className="grid grid-cols-[repeat(auto-fill,minmax(7.5rem,1fr))] gap-[var(--d-gap-s)]">
            {others.map((c) => (
              <li key={c.key}>
                <Tile cam={c} onPick={() => ctx.setSettings({ dockCamera: c.key })} />
              </li>
            ))}
          </ul>
        </PanelSection>
      )}
    </div>
  );
}

function Stage({ cam, on, playing, setPlaying, timeZone, relayDown }: { cam: DockCam; on: boolean; playing: boolean; setPlaying: (v: boolean) => void; timeZone: string; relayDown: boolean }) {
  const t = useT(pickerMessages);
  const live = useLiveVideo(cam.feed?.path ?? "", !!cam.feed && on && !relayDown);
  const showVideo = !!cam.feed && on && live.picture;
  const latest = cam.still?.latest ?? null;
  const problem = cam.feed && on ? (relayDown ? "relay" : live.state === "denied" ? "denied" : live.state === "failed" ? "failed" : null) : null;
  const connecting = !!cam.feed && on && !problem && !live.picture;
  return (
    <figure className="overflow-hidden rounded-lg border border-line bg-black">
      <div className="relative aspect-video">
        {latest && cam.still && !showVideo && <MediaImg sid={cam.still.sid} sha256={latest.sha256} alt={t("dockStillOf", { name: cam.name, time: localTime(latest.start, timeZone) })} className="absolute inset-0 size-full object-contain" />}
        {!latest && !showVideo && (
          <div className="absolute inset-0 flex items-center justify-center text-white/60">
            <VideoOff aria-hidden className="size-6" />
          </div>
        )}
        {cam.feed && <video ref={live.video} autoPlay muted playsInline aria-label={t("dockLiveOf", { name: cam.name })} className={clsx("absolute inset-0 size-full object-contain", !showVideo && "invisible")} />}
        <div className="absolute start-2 top-2 flex items-center gap-1.5">
          {showVideo ? (
            <span className="inline-flex items-center gap-1.5 rounded bg-black/70 px-1.5 py-0.5 text-xs font-semibold text-white">
              <span aria-hidden className="size-2 rounded-full bg-bad motion-safe:animate-pulse" />
              {t("dockLive")}
            </span>
          ) : (
            latest && <span className="rounded bg-black/70 px-1.5 py-0.5 font-mono text-xs text-white tabular-nums">{t("dockStillAt", { time: localTime(latest.start, timeZone).slice(11) })}</span>
          )}
        </div>
        {(connecting || problem) && (
          <div role="status" className="absolute inset-x-0 bottom-0 flex items-center gap-2 bg-black/70 px-2 py-1 text-xs text-white">
            {connecting && <Loader2 aria-hidden className="size-3.5 animate-spin motion-reduce:animate-none" />}
            {problem === "denied" && <ShieldOff aria-hidden className="size-3.5" />}
            <span className="min-w-0 flex-1 truncate">
              {problem === "relay" ? t("dockRelayDown") : problem === "denied" ? t("dockLiveDenied") : problem === "failed" ? t("dockLiveFailed") : t("dockConnecting")}
            </span>
            {problem === "failed" && (
              <button type="button" onClick={live.retry} className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-semibold hover:bg-white/15">
                <RotateCcw aria-hidden className="size-3.5" />
                {t("dockRetry")}
              </button>
            )}
          </div>
        )}
      </div>
      <figcaption className="flex items-center gap-2 bg-surface px-2 py-1.5">
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-semibold text-fg">{cam.name}</span>
          {cam.station && <span className="block truncate text-xs text-fg-muted">{cam.station}</span>}
        </span>
        {cam.feed && <IconButton label={playing ? t("dockPause") : t("dockPlay")} icon={playing ? Pause : Play} onClick={() => setPlaying(!playing)} />}
      </figcaption>
    </figure>
  );
}

function Tile({ cam, onPick }: { cam: DockCam; onPick: () => void }) {
  const t = useT(pickerMessages);
  const latest = cam.still?.latest ?? null;
  return (
    <button
      type="button"
      onClick={onPick}
      aria-label={t("dockShowCamera", { name: cam.name })}
      title={cam.name}
      className="group block w-full overflow-hidden rounded-md border border-line bg-surface text-start hover:border-fg-subtle"
    >
      <span className="relative block aspect-video bg-black">
        {latest && cam.still ? (
          <MediaImg thumb sid={cam.still.sid} sha256={latest.sha256} alt="" className="size-full" />
        ) : (
          <span className="flex size-full items-center justify-center text-white/60">
            <Video aria-hidden className="size-5" />
          </span>
        )}
        {cam.feed && (
          <span className="absolute end-1 top-1 inline-flex items-center gap-1 rounded bg-black/70 px-1 text-xs font-semibold uppercase text-white">
            <span aria-hidden className="size-1.5 rounded-full bg-bad" />
            {t("dockLive")}
          </span>
        )}
      </span>
      <span className="block truncate px-1.5 py-1 text-xs font-medium text-fg">{cam.name}</span>
    </button>
  );
}
