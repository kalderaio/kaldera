import { clsx } from "clsx";
import { useId, useRef, type ReactNode } from "react";
import { Select } from "./forms";

export type SectionMark = { text: string; tone: "muted" | "accent" | "bad" };
export type SectionItem<T extends string> = { id: T; label: string; marks?: SectionMark[] };

const TONE: Record<SectionMark["tone"], string> = { muted: "text-fg-muted", accent: "text-accent", bad: "text-bad" };

/**
 * One topic of a long page at a time: a grouped list beside it, or a select above it on small screens. For more topics
 * than a row of tabs holds. The caller keeps the choice, in the address, and any draft that spans the topics.
 */
export function SectionNav<T extends string>({ label, groups, value, onChange, children }: { label: string; groups: { label: string; items: SectionItem<T>[] }[]; value: T; onChange: (id: T) => void; children: ReactNode }) {
  const id = useId();
  const body = useRef<HTMLDivElement>(null);
  const choose = (next: T) => {
    onChange(next);
    if ((body.current?.getBoundingClientRect().top ?? 0) < 0) body.current?.scrollIntoView?.({ block: "start" });
  };
  const text = (i: SectionItem<T>) => [i.label, ...(i.marks ?? []).map((m) => m.text)].join(" · ");
  return (
    <div className="grid items-start gap-4 lg:grid-cols-[14rem_minmax(0,1fr)] lg:gap-6">
      <div className="lg:hidden">
        <Select aria-label={label} value={value} onChange={(e) => choose(e.target.value as T)} options={groups.flatMap((g) => g.items.map((i) => ({ value: i.id, label: text(i) })))} />
      </div>
      <nav aria-label={label} className="sticky top-4 flex flex-col gap-4 max-lg:hidden">
        {groups.map((g, n) => (
          <div key={g.label}>
            <p id={`${id}-${n}`} className="px-3 pb-1 text-xs font-semibold text-fg-muted">{g.label}</p>
            <ul aria-labelledby={`${id}-${n}`} className="flex flex-col gap-0.5">
              {g.items.map((i) => (
                <li key={i.id}>
                  <button
                    type="button"
                    aria-current={i.id === value ? "true" : undefined}
                    onClick={() => choose(i.id)}
                    className={clsx(
                      "flex w-full items-baseline justify-between gap-2 rounded-lg px-3 py-1.5 text-start text-sm focus-visible:outline-2 focus-visible:outline-accent",
                      i.id === value ? "bg-accent-soft font-semibold text-fg" : "text-fg hover:bg-surface-2",
                    )}
                  >
                    <span className="min-w-0">{i.label}</span>{" "}
                    <span className="flex shrink-0 gap-1.5 text-xs font-medium">
                      {i.marks?.map((m) => <span key={m.text} className={TONE[m.tone]}>{m.text}</span>)}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </nav>
      <div ref={body} className="min-w-0 scroll-mt-4">{children}</div>
    </div>
  );
}
