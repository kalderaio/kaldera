import { useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { X } from "lucide-react";
import { useT } from "@openkaldera/app-sdk";
import { shortLabel, type Channel } from "@openkaldera/sdk";
import { Button } from "@openkaldera/ui";
import { liveMessages } from "./messages";

const VISIBLE = 16;

/**
 * The selection as a toolbar of removable chips, in display order. One tab stop: arrows move between chips,
 * Home and End jump, Delete or Backspace removes the focused chip and focus moves to its neighbour. Beyond 16
 * chips a "+N more" button reveals the rest.
 */
export function SelectionChips({ sids, byCode, onRemove, after }: { sids: string[]; byCode: Map<string, Channel>; onRemove: (sid: string) => void; after?: ReactNode }) {
  const t = useT(liveMessages);
  const [expanded, setExpanded] = useState(false);
  const [active, setActive] = useState(0);
  const bar = useRef<HTMLDivElement>(null);
  const shown = expanded ? sids : sids.slice(0, VISIBLE);
  const hidden = sids.length - shown.length;
  const current = Math.min(active, Math.max(0, shown.length - 1));

  const focusAt = (i: number) => {
    setActive(i);
    requestAnimationFrame(() => bar.current?.querySelectorAll<HTMLElement>("[data-chip]")[i]?.focus());
  };
  const onKey = (e: KeyboardEvent<HTMLButtonElement>, i: number) => {
    const last = shown.length - 1;
    const go: Record<string, number> = { ArrowRight: Math.min(last, i + 1), ArrowLeft: Math.max(0, i - 1), Home: 0, End: last };
    if (e.key in go) {
      e.preventDefault();
      focusAt(go[e.key]!);
    } else if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      onRemove(shown[i]!);
      if (shown.length > 1) focusAt(Math.min(i, shown.length - 2));
    }
  };

  return (
    <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
      {sids.length > 0 && (
        <div ref={bar} role="toolbar" aria-label={t("selection")} aria-describedby="live-chips-help" className="flex flex-wrap items-center gap-1.5">
          {shown.map((sid, i) => {
            const c = byCode.get(sid);
            return (
              <button
                key={sid}
                type="button"
                data-chip
                tabIndex={i === current ? 0 : -1}
                aria-label={t("chip", { sid })}
                title={sid}
                onFocus={() => setActive(i)}
                onKeyDown={(e) => onKey(e, i)}
                onClick={() => onRemove(sid)}
                className="inline-flex h-7 items-center gap-1 rounded-md border border-line bg-surface-2 ps-2.5 pe-1.5 font-mono text-xs text-fg hover:border-bad/50 focus-visible:outline-2 focus-visible:outline-accent"
              >
                {c ? shortLabel(c) : sid}
                <X aria-hidden className="size-3.5 text-fg-muted" />
              </button>
            );
          })}
        </div>
      )}
      <p id="live-chips-help" className="sr-only">
        {t("chipsHelp")}
      </p>
      {(hidden > 0 || expanded) && sids.length > VISIBLE && (
        <Button size="sm" variant="ghost" aria-expanded={expanded} onClick={() => setExpanded((v) => !v)}>
          {expanded ? t("fewer") : t("more", { count: hidden })}
        </Button>
      )}
      {after}
    </div>
  );
}
