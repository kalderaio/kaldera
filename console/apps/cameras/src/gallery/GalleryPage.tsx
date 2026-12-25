import { useCallback, useMemo, useState } from "react";
import { useSearchParams } from "react-router";
import { Clock, Download, SlidersHorizontal, X } from "lucide-react";
import { downloadSegment, uniqueSegments, useMediaPages, useMediaUsage, type MediaStream, type Segment } from "@openkaldera/sdk";
import { Button, Drawer, EmptyState, ErrorState, Loading } from "@openkaldera/ui";
import { camFromSids, liveHref } from "../links";
import { useCams, useWide } from "../shared/hooks";
import { Viewer } from "../shared/Viewer";
import { Workspace } from "../shared/Workspace";
import { fmt, useCamerasT } from "../text";
import { CaptureChart } from "./CaptureChart";
import { Filters } from "./Filters";
import { MomentStrip } from "./MomentStrip";
import { around, parseQuery, searched, windowOf, writeQuery, type GalleryQuery } from "./query";
import { segKey, ThumbGrid } from "./ThumbGrid";

const PAGE = 120;
/** Files are fetched one by one with the session token, so a bulk download is kept small. */
export const BULK_MAX = 50;

/**
 * Search stills and clips: filters in one bar (window, cameras, kind), captures per camera per hour under it, then
 * every file as a dense grid. The query is in the address (cam, from, to, kind, at), so it can be shared.
 */
export function GalleryPage() {
  const t = useCamerasT();
  const data = useCams();
  const all = useMemo(() => data.streams.data ?? [], [data.streams.data]);
  const wide = useWide();
  const [params, setParams] = useSearchParams();
  const q = parseQuery(params);
  const [opened] = useState(() => Date.now());
  const win = windowOf(q, opened);
  const streams = searched(all, q);
  const byId = useMemo(() => new Map(all.map((s) => [s.sid, s])), [all]);
  const [sheet, setSheet] = useState(false);
  const set = useCallback((patch: Partial<GalleryQuery>) => setParams((prev) => writeQuery(prev, patch), { replace: true }), [setParams]);
  const invalid = Date.parse(win.from) >= Date.parse(win.to);

  const liveCam = camFromSids(streams.map((s) => s.sid), data.cams);
  const hrefs = { live: liveHref(liveCam?.key ?? null, q.at), wall: "", gallery: `gallery?${params}` };
  const filters = (stacked: boolean) => <Filters all={all} q={q} win={win} stacked={stacked} onChange={set} />;

  return (
    <Workspace
      title={t("galleryTitle")}
      view="gallery"
      hrefs={hrefs}
      actions={
        wide ? (
          filters(false)
        ) : (
          <Button size="sm" onClick={() => setSheet(true)} aria-haspopup="dialog">
            <SlidersHorizontal aria-hidden className="size-4" />
            {t("filters")}
          </Button>
        )
      }
    >
      {!wide && (
        <Drawer open={sheet} title={t("filters")} onClose={() => setSheet(false)} width="min(24rem, 100vw)">
          {filters(true)}
        </Drawer>
      )}
      {data.streams.isPending ? (
        <Loading />
      ) : data.streams.isError ? (
        <ErrorState error={data.streams.error} onRetry={() => data.streams.refetch()} />
      ) : all.length === 0 ? (
        <EmptyState title={t("noCameras")} description={t("noCamerasHint")} />
      ) : streams.length === 0 ? (
        <EmptyState title={t("noCameraChosen")} description={t("noCameraChosenHint")} />
      ) : invalid ? (
        <EmptyState title={t("fromAfterTo")} description={t("noFramesHint")} />
      ) : (
        <Results streams={streams} byId={byId} win={win} q={q} set={set} />
      )}
    </Workspace>
  );
}

function Results({ streams, byId, win, q, set }: { streams: MediaStream[]; byId: Map<string, MediaStream>; win: { from: string; to: string }; q: GalleryQuery; set: (p: Partial<GalleryQuery>) => void }) {
  const t = useCamerasT();
  const sids = streams.map((s) => s.sid).sort();
  const pages = useMediaPages(sids, win.from, win.to, PAGE);
  const items = useMemo(() => uniqueSegments(pages.data?.pages ?? []), [pages.data]);
  const usage = useMediaUsage(sids, win.from, win.to);
  const [viewer, setViewer] = useState<{ items: Segment[] | null; index: number } | null>(null);
  const [selected, setSelected] = useState<Map<string, Segment>>(new Map());
  const [busy, setBusy] = useState<{ done: number; total: number } | null>(null);
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = pages;
  const more = useCallback(() => {
    if (hasNextPage && !isFetchingNextPage) void fetchNextPage();
  }, [hasNextPage, isFetchingNextPage, fetchNextPage]);

  const toggle = (s: Segment) =>
    setSelected((m) => {
      const next = new Map(m);
      if (next.has(segKey(s))) next.delete(segKey(s));
      else if (next.size < BULK_MAX) next.set(segKey(s), s);
      return next;
    });
  const downloadAll = async () => {
    const list = [...selected.values()];
    setBusy({ done: 0, total: list.length });
    for (const [i, s] of list.entries()) {
      await downloadSegment(s).catch(() => undefined);
      setBusy({ done: i + 1, total: list.length });
    }
    setBusy(null);
    setSelected(new Map());
  };
  const moment = (at: string) => {
    setViewer(null);
    set({ cams: null, kind: "all", ...around(at), at });
  };
  const files = usage.data?.streams.reduce((n, s) => n + s.files, 0);
  const bytes = usage.data?.streams.reduce((n, s) => n + s.bytes, 0);

  return (
    <>
      <CaptureChart streams={streams} from={win.from} to={win.to} at={q.at} onZoom={(from, to) => set({ from, to })} />
      {q.at && <MomentStrip streams={streams} at={q.at} onAt={(at) => set({ at })} onClose={() => set({ at: null })} onOpen={(list, index) => setViewer({ items: list, index })} />}
      <div className="flex min-h-9 flex-wrap items-center gap-2 px-3 py-1.5 text-xs">
        <p role="status" className="text-fg-muted">
          {files !== undefined && bytes !== undefined ? t("windowTotal", { count: files, bytes: fmt.bytes(bytes), cameras: streams.length }) : ""}
        </p>
        {!q.at && items.length > 0 && (
          <Button size="sm" variant="ghost" onClick={() => set({ at: items[0]!.start })}>
            <Clock aria-hidden className="size-4" />
            {t("momentAllNewest")}
          </Button>
        )}
        {selected.size > 0 && (
          <div role="group" aria-label={t("selection")} className="ms-auto flex items-center gap-2">
            <span className="font-medium text-fg">{t("selectedCount", { count: selected.size, max: BULK_MAX })}</span>
            <Button size="sm" variant="primary" onClick={() => void downloadAll()} loading={!!busy}>
              <Download aria-hidden className="size-4" />
              {busy ? t("downloading", { done: busy.done, total: busy.total }) : t("downloadSelected")}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setSelected(new Map())} disabled={!!busy}>
              <X aria-hidden className="size-4" />
              {t("clearSelection")}
            </Button>
          </div>
        )}
      </div>
      {pages.isPending ? (
        <Loading />
      ) : pages.isError ? (
        <ErrorState error={pages.error} onRetry={() => pages.refetch()} />
      ) : items.length === 0 ? (
        <EmptyState title={t("noFrames")} description={t("noFramesHint")} />
      ) : (
        <ThumbGrid
          items={items}
          cameras={byId}
          many={streams.length > 1}
          hasMore={!!hasNextPage}
          loadingMore={isFetchingNextPage}
          onMore={more}
          selected={new Set(selected.keys())}
          onToggle={toggle}
          onOpen={(i) => setViewer({ items: null, index: i })}
        />
      )}
      {viewer && (
        <Viewer
          items={viewer.items ?? items}
          index={viewer.index}
          cameras={byId}
          onIndex={(i) => setViewer((v) => v && { ...v, index: i })}
          onClose={() => setViewer(null)}
          onNeedOlder={viewer.items ? undefined : more}
          onMoment={moment}
        />
      )}
    </>
  );
}
