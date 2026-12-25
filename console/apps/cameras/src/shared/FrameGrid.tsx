import { useCallback, useMemo, useState } from "react";
import { useNavigate } from "react-router";
import { Film } from "lucide-react";
import { uniqueSegments, useMediaPages, type MediaStream, type Segment } from "@openkaldera/sdk";
import { Button, EmptyState, ErrorState, Loading } from "@openkaldera/ui";
import { momentHref } from "../links";
import { cameraName } from "../model";
import { fmt, useCamerasT } from "../text";
import { MediaImage } from "./MediaImage";
import { Viewer } from "./Viewer";
import { useAppPath } from "./ViewSwitch";

/** The viewer loads older pages as it reaches the end. */
export function FrameGrid({ cameras, from, to, pageSize = 60 }: { cameras: MediaStream[]; from: string; to: string; pageSize?: number }) {
  const t = useCamerasT();
  const sids = useMemo(() => cameras.map((c) => c.sid).sort(), [cameras]);
  const byId = useMemo(() => new Map(cameras.map((c) => [c.sid, c])), [cameras]);
  const q = useMediaPages(sids, from, to, pageSize);
  const items = useMemo(() => uniqueSegments(q.data?.pages ?? []), [q.data]);
  const [open, setOpen] = useState<number | null>(null);
  const navigate = useNavigate();
  const path = useAppPath();
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = q;
  const more = useCallback(() => {
    if (hasNextPage && !isFetchingNextPage) void fetchNextPage();
  }, [hasNextPage, isFetchingNextPage, fetchNextPage]);

  if (sids.length === 0) return <EmptyState title={t("noCameraChosen")} description={t("noCameraChosenHint")} />;
  if (q.isPending) return <Loading />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  if (items.length === 0) return <EmptyState title={t("noFrames")} description={t("noFramesHint")} />;

  const days = groupByDay(items);
  return (
    <>
      <div className="flex flex-col gap-6">
        {days.map(([day, list]) => (
          <section key={day} aria-label={fmt.day(list[0]!.s.start)}>
            <h3 className="type-caption mb-2 font-medium text-fg-muted">
              {fmt.day(list[0]!.s.start)}
            </h3>
            <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6">
              {list.map(({ s, i }) => (
                <li key={`${s.sid}/${s.sha256}`}>
                  <Tile s={s} cam={byId.get(s.sid)} many={sids.length > 1} onOpen={() => setOpen(i)} />
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
      <div className="mt-4 flex items-center gap-3">
        {q.hasNextPage ? (
          <Button onClick={more} loading={q.isFetchingNextPage}>
            {t("loadOlder")}
          </Button>
        ) : (
          <p className="text-sm text-fg-muted">{t("allShown", { count: items.length })}</p>
        )}
      </div>
      {open !== null && <Viewer items={items} index={open} cameras={byId} onIndex={setOpen} onClose={() => setOpen(null)} onNeedOlder={more} onMoment={(at) => navigate(path(momentHref(at)))} />}
    </>
  );
}

function Tile({ s, cam, many, onOpen }: { s: Segment; cam?: MediaStream; many: boolean; onOpen: () => void }) {
  const t = useCamerasT();
  const name = cam ? cameraName(cam) : s.sid;
  const label = t("openFrame", { camera: name, time: fmt.dateTime(s.start) });
  return (
    <button type="button" onClick={onOpen} aria-label={label} className="group block w-full overflow-hidden rounded-lg border border-line bg-surface text-start focus-visible:outline-2 focus-visible:outline-accent">
      {s.format === "mp4" ? (
        <div className="flex aspect-video w-full items-center justify-center bg-black text-white/80">
          <Film aria-hidden className="size-8" />
        </div>
      ) : (
        <MediaImage sid={s.sid} sha256={s.sha256} alt="" thumb className="aspect-video w-full transition-opacity group-hover:opacity-90" />
      )}
      <span className="flex items-baseline justify-between gap-2 px-2 py-1 text-xs">
        <span className="font-medium tabular-nums text-fg">{fmt.time(s.start)}</span>
        {many && <span className="truncate text-fg-muted">{name}</span>}
      </span>
    </button>
  );
}

/** Keeps each item's index in the full list. */
function groupByDay(items: Segment[]): [string, { s: Segment; i: number }[]][] {
  const out = new Map<string, { s: Segment; i: number }[]>();
  items.forEach((s, i) => {
    const d = new Date(s.start);
    const key = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
    if (!out.has(key)) out.set(key, []);
    out.get(key)!.push({ s, i });
  });
  return [...out];
}
