import { useState } from "react";
import { Link } from "react-router";
import { mediaUrl, useLiveFeeds, useMediaObjectUrl, useMediaStreams, type LiveFeed } from "@openkaldera/sdk";
import { LivePlayer } from "@openkaldera/registry";
import { Card, CardHeader, Select } from "@openkaldera/ui";
import type { Station } from "./model";
import { useET, type Clock } from "./shared";

/** The cameras at the volcano's places; a camera already streaming comes first. */
export function feedsAt(feeds: LiveFeed[], sites: Set<string> | null): LiveFeed[] {
  return feeds.filter((f) => !sites || sites.has(f.site_id)).sort((a, b) => Number(!!b.state?.ready) - Number(!!a.state?.ready) || a.label.localeCompare(b.label));
}

export function Camera({ sites, stations, clock }: { sites: Set<string> | null; stations: Station[]; clock: Clock }) {
  const t = useET();
  const q = useLiveFeeds();
  const [asked, setAsked] = useState<string | null>(null);
  const [first, setFirst] = useState<string | null>(null);
  const feeds = feedsAt(q.data?.feeds ?? [], sites);
  // The choice holds while feeds start and stop, so the picture never changes camera by itself.
  if (!first && feeds[0]) setFirst(feeds[0].id);
  const feed = feeds.find((f) => f.id === (asked ?? first)) ?? feeds[0];
  return (
    <Card className="shrink-0 overflow-hidden">
      <CardHeader title={feeds.length === 1 ? feed!.label : t("camera")} actions={<Link to="/cameras" className="text-sm text-link hover:underline">{t("allCameras")}</Link>} />
      {feeds.length > 1 && (
        <div className="border-b border-line px-4 py-2">
          <Select aria-label={t("chooseCamera")} value={feed!.id} onChange={(e) => setAsked(e.target.value)} options={feeds.map((f) => ({ value: f.id, label: f.label }))} />
        </div>
      )}
      {/* An idle camera is asked for with a click: watching it makes the relay pull it over the place's link. */}
      {feed ? <LivePlayer className="w-full lg:max-h-[30dvh]" key={feed.id} feed={feed} autoPlay={feed.warm || !!feed.state?.ready} /> : <NewestStill stations={stations} pending={q.isPending} failed={q.isError} clock={clock} />}
    </Card>
  );
}

function NewestStill({ stations, pending, failed, clock }: { stations: Station[]; pending: boolean; failed: boolean; clock: Clock }) {
  const t = useET();
  const streams = useMediaStreams(["image"]);
  const mine = new Set(stations.map((s) => s.key));
  const newest = (streams.data ?? []).filter((s) => s.latest && mine.has(`${s.network}.${s.station}`)).sort((a, b) => b.latest!.start.localeCompare(a.latest!.start))[0];
  const { src } = useMediaObjectUrl(newest ? mediaUrl(newest.sid, newest.latest!.sha256) : null);
  if (!newest) return <p className="px-4 py-3 text-sm text-fg-muted">{pending || streams.isPending ? t("loading") : t(failed || streams.isError ? "camerasDown" : "noCamera")}</p>;
  return (
    <>
      {src && <img src={src} alt={t("stillAlt", { station: newest.station })} className="aspect-video w-full bg-black object-contain" />}
      <p className="px-4 py-2 text-sm text-fg-muted">{t("stillAt", { time: clock(newest.latest!.start) })}</p>
    </>
  );
}
