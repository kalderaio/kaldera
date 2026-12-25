import { clsx } from "clsx";
import { useT } from "@openkaldera/i18n";
import { notificationMessages } from "./messages";
import { sourceLabel } from "./severity";
import { SOURCES, type FeedItem, type Source } from "./types";

/** Filter chips by source, each with its count; pressed state is announced (aria-pressed). */
export function SourceFilter({ items, value, onChange }: { items: FeedItem[]; value: Source | "all"; onChange: (v: Source | "all") => void }) {
  const t = useT(notificationMessages);
  return (
    <div role="group" aria-label={t("filterBy")} className="flex flex-wrap gap-1.5 border-b border-line px-3 py-2">
      {(["all", ...SOURCES] as const).map((s) => {
        const n = s === "all" ? items.length : items.filter((x) => x.source === s).length;
        const on = value === s;
        return (
          <button
            key={s}
            type="button"
            aria-pressed={on}
            onClick={() => onChange(s)}
            className={clsx(
              "rounded-full border px-2.5 py-0.5 text-xs focus-visible:outline-2 focus-visible:outline-accent max-sm:py-1.5",
              on ? "border-accent bg-accent-soft font-semibold text-accent" : "border-line text-fg-muted hover:bg-surface-2",
            )}
          >
            {s === "all" ? t("all") : t(sourceLabel[s])} <span className="tabular-nums">{n}</span>
          </button>
        );
      })}
    </div>
  );
}
