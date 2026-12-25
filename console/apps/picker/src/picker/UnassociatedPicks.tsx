/**
 * Unassociated picks in the seismogram's window: drawn dimmed on their traces, listed from the toolbar, and taken
 * into the event being picked by a click (then Add), by I at the cursor, or from the list.
 */
import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import clsx from "clsx";
import { Plus } from "lucide-react";
import { formatNumber, useT } from "@openkaldera/app-sdk";
import { Button } from "@openkaldera/ui";
import type { PhasePick, PickWindow, Seismogram, SeismoTrack } from "@openkaldera/wavecharts";
import { usePicks, type Pick } from "../api";
import { pickerMessages } from "../messages";
import { Popover } from "../shared/Popover";
import { localTime } from "../shared/util";
import { asCandidates, candidatesOf, trackFor } from "./unassociated";

export type Unassociated = ReturnType<typeof useUnassociated>;

export function useUnassociated(o: { seis: Seismogram | null; volcano: string | null; catalogue: string; window: PickWindow | null; tracks: SeismoTrack[]; draftPicks: PhasePick[]; take: (p: Pick) => void }) {
  const q = usePicks(o.volcano && o.window ? { volcano: o.volcano, catalogue: o.catalogue, start: o.window.start, end: o.window.end, state: "unassociated" } : null);
  const list = useMemo(() => candidatesOf(q.data ?? [], o.draftPicks, o.tracks).sort((a, b) => Date.parse(a.time) - Date.parse(b.time)), [q.data, o.draftPicks, o.tracks]);
  const [open, setOpen] = useState<{ id: string | null; at?: { x: number; y: number } } | null>(null);
  const take = useRef(o.take);
  take.current = o.take;
  const listRef = useRef(list);
  listRef.current = list;

  useEffect(() => {
    o.seis?.setCandidates(asCandidates(list, open?.id ?? null));
  }, [o.seis, list, open?.id]);

  useEffect(() => {
    if (!o.seis) return;
    return o.seis.events.on("candidate", (c) => {
      const p = listRef.current.find((x) => x.id === c.id);
      if (!p) return;
      if (c.via === "key") take.current(p);
      else setOpen({ id: c.id, at: { x: c.x, y: c.y } });
    });
  }, [o.seis]);

  // A pick taken (or gone from the window) closes its popover.
  useEffect(() => {
    if (open?.id && !list.some((p) => p.id === open.id)) setOpen(null);
  }, [list, open?.id]);

  return { list, loading: q.isFetching, error: q.isError, open, setOpen };
}

/** The toolbar's button: how many there are; it opens the list. */
export function UnassociatedButton({ u, anchor }: { u: Unassociated; anchor: RefObject<HTMLButtonElement | null> }) {
  const t = useT(pickerMessages);
  const n = u.list.length;
  const listOpen = !!u.open && !u.open.id;
  return (
    <button
      ref={anchor}
      type="button"
      aria-expanded={listOpen}
      aria-haspopup="dialog"
      title={t("unTitle")}
      onClick={() => u.setOpen(listOpen ? null : { id: null })}
      className={clsx("inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md border px-2 text-xs font-semibold", n ? "border-line text-fg hover:bg-surface-2" : "border-transparent text-fg-muted")}
    >
      <svg aria-hidden width={10} height={14} className="shrink-0">
        <line x1={5} x2={5} y1={1} y2={13} stroke="var(--c-accent)" strokeOpacity={0.6} strokeWidth={2} strokeDasharray="3 2" />
      </svg>
      {u.error ? t("unError") : t("unCount", { count: n })}
    </button>
  );
}

/** The popover: one pick (where it was clicked) or the whole list (from the toolbar). */
export function UnassociatedPopover({ u, anchor, tracks, timeZone, canTake, takeReason, onTake }: { u: Unassociated; anchor: RefObject<HTMLButtonElement | null>; tracks: SeismoTrack[]; timeZone: string; canTake: boolean; takeReason: string; onTake: (p: Pick) => void }) {
  const t = useT(pickerMessages);
  if (!u.open) return null;
  const one = u.open.id ? u.list.filter((p) => p.id === u.open!.id) : u.list;
  const label = (sid: string) => trackFor(sid, tracks)?.label ?? sid.replace(/^FDSN:/, "");
  return (
    <Popover
      open
      onClose={() => u.setOpen(null)}
      at={u.open.at}
      anchor={u.open.at ? undefined : anchor}
      label={u.open.id ? t("unOne") : t("unTitle")}
      className="w-80"
    >
      <div className="border-b border-line px-3 py-2">
        <p className="text-sm font-semibold text-fg">{u.open.id ? t("unOne") : t("unTitle")}</p>
        <p className="text-xs text-fg-muted">{t("unBody")}</p>
      </div>
      {one.length === 0 ? (
        <p className="px-3 py-3 text-sm text-fg-muted">{t("unNone")}</p>
      ) : (
        <ul className="max-h-72 overflow-y-auto py-1">
          {one.map((p, i) => (
            <li key={p.id} className="flex items-center gap-2 px-3 py-1 text-xs">
              <span className={clsx("w-4 shrink-0 font-bold", p.phase === "S" ? "text-warn" : "text-accent")}>{p.phase}</span>
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium text-fg">{label(p.sid)}</span>
                <span className="block truncate font-mono tabular-nums text-fg-muted">
                  {localTime(p.time, timeZone, true).slice(11)}
                  {p.uncertainty_s != null ? ` ±${formatNumber(p.uncertainty_s, { maximumFractionDigits: 2 })} s` : ""}
                </span>
                <span className="block truncate text-fg-muted">
                  {[p.method || (p.mode === "automatic" ? t("automatic") : p.author || t("manual")), p.probability != null ? t("pickProbability", { value: formatNumber(p.probability, { maximumFractionDigits: 2 }) }) : null, p.polarity ? t(`unPolarity_${p.polarity}` as "unPolarity_up") : null]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
              </span>
              <Button size="sm" variant={u.open?.id ? "primary" : "secondary"} data-autofocus={i === 0 ? true : undefined} disabled={!canTake} disabledReason={canTake ? undefined : takeReason} aria-label={t("unTakeOne", { phase: p.phase, station: label(p.sid) })} onClick={() => onTake(p)}>
                <Plus aria-hidden className="size-3.5" />
                {t("unTake")}
              </Button>
            </li>
          ))}
        </ul>
      )}
      <p className="border-t border-line px-3 py-1.5 text-xs text-fg-muted">{t("unKeyHint")}</p>
    </Popover>
  );
}
