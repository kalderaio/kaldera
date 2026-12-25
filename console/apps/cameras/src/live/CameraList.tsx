import { useId, useState } from "react";
import { Film, Image as ImageIcon, Pencil, Search, Trash2, Video } from "lucide-react";
import { preconnectLive, type LiveFeed } from "@openkaldera/sdk";
import { IconButton, StatusGlyph } from "@openkaldera/ui";
import { groupByPlace, type Cam, type CamKind, type CamStatus } from "../cams";
import { useCamerasT } from "../text";

export const KIND_ICON: Record<CamKind, typeof Video> = { live: Video, still: ImageIcon, clip: Film };

/** Cameras by place; the chosen one is marked, and those the viewer manages can be edited or removed. */
export function CameraList({
  cams,
  current,
  stateOf,
  onPick,
  canManage,
  onEdit,
  onRemove,
}: {
  cams: Cam[];
  current: string | null;
  stateOf: (c: Cam) => CamStatus;
  onPick: (c: Cam) => void;
  canManage: (f: LiveFeed) => boolean;
  onEdit: (f: LiveFeed) => void;
  onRemove: (f: LiveFeed) => void;
}) {
  const t = useCamerasT();
  const [q, setQ] = useState("");
  const searchId = useId();
  const needle = q.trim().toLowerCase();
  const shown = needle ? cams.filter((c) => `${c.name} ${c.place}`.toLowerCase().includes(needle)) : cams;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="border-b border-line p-2">
        <label htmlFor={searchId} className="sr-only">
          {t("findCamera")}
        </label>
        <div className="relative">
          <Search aria-hidden className="pointer-events-none absolute start-2 top-1/2 size-4 -translate-y-1/2 text-fg-muted" />
          <input
            id={searchId}
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={t("findCamera")}
            className="h-8 w-full rounded-md border border-line bg-surface ps-8 pe-2 text-sm text-fg placeholder:text-fg-subtle focus-visible:border-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
          />
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto py-1">
        {shown.length === 0 && <p className="px-3 py-4 text-sm text-fg-muted">{t("noMatch")}</p>}
        {groupByPlace(shown).map(([place, list]) => (
          <section key={place} aria-label={place} className="py-1">
            <h2 className="px-3 pb-0.5 pt-1.5 text-xs font-semibold uppercase tracking-wide text-fg-muted">{place}</h2>
            <ul>
              {list.map((c) => {
                const Icon = KIND_ICON[c.kind];
                const on = c.key === current;
                const state = stateOf(c);
                return (
                  <li key={c.key} className={`group flex items-center gap-1 pe-1 ${on ? "bg-accent-soft" : "hover:bg-surface-2"}`}>
                    <button
                      type="button"
                      aria-current={on ? "true" : undefined}
                      onClick={() => onPick(c)}
                      onPointerEnter={() => c.feed && preconnectLive(c.feed.path, c.feed.jitter_ms)}
                      onFocus={() => c.feed && preconnectLive(c.feed.path, c.feed.jitter_ms)}
                      className="flex min-w-0 flex-1 items-center gap-2 py-1.5 ps-3 text-start text-sm focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
                    >
                      <Icon aria-hidden className="size-4 shrink-0 text-fg-muted" />
                      <span className={`min-w-0 flex-1 truncate ${on ? "font-medium text-fg" : "text-fg"}`}>{c.name}</span>
                      <StatusGlyph status={state.status} size={10} />
                      <span className="sr-only">
                        {t(`kind_${c.kind}`)}, {t(`status_${state.label}`)}
                      </span>
                    </button>
                    {c.feed && canManage(c.feed) && (
                      <span className="flex shrink-0 opacity-0 focus-within:opacity-100 group-hover:opacity-100 max-lg:opacity-100">
                        <IconButton icon={Pencil} label={t("feedEditTitle", { name: c.name })} onClick={() => onEdit(c.feed!)} />
                        <IconButton icon={Trash2} label={t("feedRemoveTitle", { name: c.name })} onClick={() => onRemove(c.feed!)} />
                      </span>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
      </div>
    </div>
  );
}
