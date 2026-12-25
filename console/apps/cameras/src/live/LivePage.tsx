import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import { List, PanelLeftClose, PanelLeftOpen, Plus, Video } from "lucide-react";
import { resourceName, useDeleteLiveFeed, usePermissions, type LiveFeed } from "@openkaldera/sdk";
import { siteResource } from "@openkaldera/registry";
import { Button, ConfirmDialog, Drawer, EmptyState, ErrorState, Flashbar, IconButton, Loading, useNow } from "@openkaldera/ui";
import { camStatus, liveFor, recordedFor, stepCamera, stillFor, type Cam } from "../cams";
import { galleryHref, liveHref } from "../links";
import { isStill, localDay } from "../model";
import { isShortcut, useCams, useStoredFlag, useWide } from "../shared/hooks";
import { Workspace } from "../shared/Workspace";
import { useCamerasT } from "../text";
import { CameraList } from "./CameraList";
import { FeedDialog } from "./FeedDialog";
import { Stage, type StageHandle } from "./Stage";
import { TimelineStrip } from "./TimelineStrip";

type Editing = { feed?: LiveFeed } | null;

const feedName = (f: LiveFeed) => f.name || resourceName("feed", f.id);

/**
 * One camera filling the screen: the camera list beside it (collapsible), the video with a compact bar above, and
 * the day's recordings under it. The camera, day and moment are in the address (cam, day, at, src).
 */
export function LivePage() {
  const t = useCamerasT();
  const data = useCams();
  const { cams } = data;
  const now = useNow(15_000);
  const wide = useWide();
  const [params, setParams] = useSearchParams();
  const [listOpen, setListOpen] = useStoredFlag("kal.cameras.list", true);
  const [sheet, setSheet] = useState(false);
  const [editing, setEditing] = useState<Editing>(null);
  const [removing, setRemoving] = useState<LiveFeed | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const remove = useDeleteLiveFeed();
  const stage = useRef<StageHandle>(null);

  const key = params.get("cam");
  const cam = cams.find((c) => c.key === key) ?? cams.find((c) => c.kind === "live") ?? cams[0];
  const atParam = params.get("at");
  const at = atParam && !Number.isNaN(Date.parse(atParam)) ? Date.parse(atParam) : null;
  const day = params.get("day") ?? localDay(at ?? now);
  const recorded = useMemo(() => recordedFor(cam, cams), [cam, cams]);
  const src = recorded.find((s) => s.sid === params.get("src")) ?? recorded[0];

  const sites = (data.net.data?.sites ?? []).map((s) => siteResource(s));
  const create = usePermissions(sites, ["live.feeds.create"]);
  const canAdd = sites.some((s) => create.can("live.feeds.create", s));
  const feeds = data.feeds.data?.feeds ?? [];
  const manage = usePermissions(feeds.map(feedName), ["live.feeds.manage"]);

  const go = useCallback(
    (patch: Record<string, string | null>, replace = true) =>
      setParams(
        (prev) => {
          const p = new URLSearchParams(prev);
          for (const [k, v] of Object.entries(patch)) {
            if (v === null) p.delete(k);
            else p.set(k, v);
          }
          return p;
        },
        { replace },
      ),
    [setParams],
  );
  const pick = useCallback((c: Cam | undefined) => c && go({ cam: c.key, at: null, src: null }, false), [go]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!isShortcut(e)) return;
      const onControl = (e.target as HTMLElement | null)?.closest?.("button, a, summary");
      if (e.key === "f" || e.key === "F") stage.current?.fullscreen();
      else if (e.key === "ArrowRight" || e.key === "ArrowDown") pick(stepCamera(cams, cam?.key ?? null, 1));
      else if (e.key === "ArrowLeft" || e.key === "ArrowUp") pick(stepCamera(cams, cam?.key ?? null, -1));
      else if (e.key === " " && !onControl) stage.current?.playPause();
      else if (e.key === "l" || e.key === "L") go({ at: null, src: null });
      else if (e.key === "s" || e.key === "S") stage.current?.snapshot();
      else if (e.key === "p" || e.key === "P") stage.current?.pip();
      else return;
      e.preventDefault();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [cams, cam, pick, go]);

  const live = liveFor(cam, cams);
  const stillStream = stillFor(cam, cams);
  const still = stillStream?.latest ? { sid: stillStream.sid, sha256: stillStream.latest.sha256, start: stillStream.latest.start } : null;
  const iso = at === null ? null : new Date(at).toISOString();
  const hrefs = { live: liveHref(cam?.key ?? null, iso), wall: "", gallery: galleryHref(cam, cams, iso) };
  const list = (
    <CameraList
      cams={cams}
      current={cam?.key ?? null}
      stateOf={(c) => camStatus(c, now, data.relayDown)}
      onPick={(c) => {
        pick(c);
        setSheet(false);
      }}
      canManage={(f) => manage.can("live.feeds.manage", feedName(f))}
      onEdit={(f) => setEditing({ feed: f })}
      onRemove={setRemoving}
    />
  );

  return (
    <Workspace
      title={t("liveTitle")}
      view="live"
      hrefs={hrefs}
      leading={
        wide ? (
          <IconButton icon={listOpen ? PanelLeftClose : PanelLeftOpen} label={listOpen ? t("hideCameraList") : t("showCameraList")} aria-expanded={listOpen} onClick={() => setListOpen(!listOpen)} />
        ) : undefined
      }
      actions={
        <>
          {!wide && (
            <Button size="sm" onClick={() => setSheet(true)} aria-haspopup="dialog">
              <List aria-hidden className="size-4" />
              {t("camerasLegend")}
            </Button>
          )}
          {data.net.data && (
            <Button size="sm" onClick={() => setEditing({})} disabled={!canAdd} disabledReason={canAdd ? undefined : create.reason("live.feeds.create")}>
              <Plus aria-hidden className="size-4" />
              <span className="max-sm:sr-only">{t("feedAdd")}</span>
            </Button>
          )}
        </>
      }
    >
      {notice && <Flashbar tone="warn" title={notice} />}
      {data.relayDown && (
        <Flashbar tone="bad" title={t("relayDown")}>
          {t("relayDownHint")}
        </Flashbar>
      )}
      {data.pending ? (
        <Loading />
      ) : data.error ? (
        <ErrorState error={data.error} onRetry={data.retry} />
      ) : !cam ? (
        <EmptyState icon={Video} title={t("noFeeds")} description={canAdd ? t("noFeedsCanAdd") : t("noFeedsHint")} />
      ) : (
        <div className="flex min-h-0 flex-1">
          {wide && listOpen && (
            <aside aria-label={t("camerasLegend")} className="flex w-64 shrink-0 flex-col border-e border-line bg-surface">
              {list}
            </aside>
          )}
          <Stage
            ref={stage}
            cam={cam}
            live={live}
            src={src}
            at={at}
            now={now}
            relayDown={data.relayDown}
            still={still}
            hrefs={{ gallery: galleryHref(cam, cams, iso ?? new Date(now).toISOString()) }}
            onLive={() => go({ at: null, src: null })}
            onStep={(ms) => go({ at: new Date(ms).toISOString(), day: localDay(ms) })}
            timeline={
              <TimelineStrip
                streams={recorded}
                day={day}
                at={at}
                now={now}
                onDay={(d) => go({ day: d })}
                onPick={(ms, sid) => go({ at: new Date(ms).toISOString(), src: sid, day: localDay(ms) })}
              />
            }
          />
        </div>
      )}
      {!wide && (
        <Drawer open={sheet} title={t("camerasLegend")} onClose={() => setSheet(false)} width="min(22rem, 100vw)">
          <div className="flex h-full flex-col">{list}</div>
        </Drawer>
      )}
      {editing && data.net.data && (
        <FeedDialog
          doc={data.net.data}
          feed={editing.feed}
          stills={(data.streams.data ?? []).filter(isStill)}
          onClose={() => setEditing(null)}
          onSaved={(relayError) => {
            setEditing(null);
            setNotice(relayError);
          }}
        />
      )}
      {removing && (
        <ConfirmDialog
          open
          title={t("feedRemoveTitle", { name: removing.label })}
          description={t("feedRemoveBody")}
          confirmLabel={t("feedRemove")}
          busy={remove.isPending}
          error={remove.error}
          onCancel={() => setRemoving(null)}
          onConfirm={() => remove.mutate(removing.id, { onSuccess: () => setRemoving(null) })}
        />
      )}
    </Workspace>
  );
}
