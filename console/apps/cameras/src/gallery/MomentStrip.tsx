import { ChevronLeft, ChevronsLeft, ChevronRight, ChevronsRight, Film, X } from "lucide-react";
import { useMediaNear, type MediaStream, type Segment } from "@openkaldera/sdk";
import { IconButton } from "@openkaldera/ui";
import { cameraName, isStill } from "../model";
import { MediaImage } from "../shared/MediaImage";
import { fmt, useCamerasT } from "../text";

/** Every searched camera at one moment: the file nearest it from each, side by side, stepped a minute or ten. */
export function MomentStrip({ streams, at, onAt, onClose, onOpen }: { streams: MediaStream[]; at: string; onAt: (at: string) => void; onClose: () => void; onOpen: (items: Segment[], index: number) => void }) {
  const t = useCamerasT();
  const sids = streams.map((s) => s.sid);
  const q = useMediaNear(sids, at, 1800);
  const ms = Date.parse(at);
  const step = (min: number) => onAt(new Date(ms + min * 60_000).toISOString());
  const found = streams.map((s) => q.data?.get(s.sid) ?? null);
  const items = found.filter((x): x is Segment => !!x);
  return (
    <section aria-label={t("momentTitle", { time: fmt.dateTime(ms) })} className="border-b border-line bg-surface px-3 py-2">
      <div className="mb-2 flex flex-wrap items-center gap-1">
        <h2 className="me-2 text-sm font-semibold text-fg">{t("momentTitle", { time: fmt.dateTime(ms) })}</h2>
        <IconButton icon={ChevronsLeft} label={t("stepBack", { count: 10 })} onClick={() => step(-10)} />
        <IconButton icon={ChevronLeft} label={t("stepBack", { count: 1 })} onClick={() => step(-1)} />
        <IconButton icon={ChevronRight} label={t("stepForward", { count: 1 })} onClick={() => step(1)} />
        <IconButton icon={ChevronsRight} label={t("stepForward", { count: 10 })} onClick={() => step(10)} />
        <IconButton icon={X} label={t("momentClose")} onClick={onClose} className="ms-auto" />
      </div>
      <ul className="flex gap-2 overflow-x-auto pb-1">
        {streams.map((s, i) => {
          const seg = found[i];
          const name = cameraName(s);
          const diff = seg ? Math.round((Date.parse(seg.start) - ms) / 1000) : null;
          return (
            <li key={s.sid} className="w-48 shrink-0 sm:w-56">
              {seg ? (
                <button
                  type="button"
                  onClick={() => onOpen(items, items.indexOf(seg))}
                  aria-label={t("openFrame", { camera: name, time: fmt.dateTime(seg.start) })}
                  className="block w-full overflow-hidden rounded-md border border-line text-start focus-visible:outline-2 focus-visible:outline-accent"
                >
                  {isStill(s) ? (
                    <MediaImage sid={s.sid} sha256={seg.sha256} alt="" thumb className="aspect-video w-full" />
                  ) : (
                    <span className="flex aspect-video w-full items-center justify-center bg-black text-white/80">
                      <Film aria-hidden className="size-6" />
                    </span>
                  )}
                  <span className="block truncate px-1.5 pt-0.5 text-xs font-medium text-fg">{name}</span>
                  <span className="block px-1.5 pb-1 text-xs tabular-nums text-fg-muted">
                    {fmt.time(seg.start)} · {diff === 0 ? t("exactMoment") : `${diff! > 0 ? "+" : "−"}${fmt.every(Math.abs(diff!))}`}
                  </span>
                </button>
              ) : (
                <div className="flex aspect-video w-full flex-col items-center justify-center rounded-md border border-dashed border-line px-2 text-center text-xs text-fg-muted">
                  <span className="font-medium text-fg">{name}</span>
                  {q.isPending ? t("loadingShort") : t("nothingNear")}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
