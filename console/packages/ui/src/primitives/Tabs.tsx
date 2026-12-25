import { clsx } from "clsx";
import { useRef, type KeyboardEvent } from "react";

/** For the panel's aria-labelledby: <div role="tabpanel" id={panelId} aria-labelledby={tabId(panelId, value)}>. */
export function tabId(panelId: string, tab: string): string {
  return `${panelId}-tab-${tab}`;
}

/**
 * Underline tabs (WAI-ARIA tabs pattern): one tab stop, arrows move and select, Home/End jump. Pass panelId to
 * link the tabs to the panel they control. A tab's mark is a short word for a problem inside it.
 */
export function Tabs<T extends string>({
  label,
  tabs,
  value,
  onChange,
  panelId,
}: {
  label: string;
  tabs: { id: T; label: string; mark?: string }[];
  value: T;
  onChange: (id: T) => void;
  panelId?: string;
}) {
  const list = useRef<HTMLDivElement>(null);
  const onKeyDown = (e: KeyboardEvent) => {
    const i = tabs.findIndex((t) => t.id === value);
    const go = (n: number) => {
      e.preventDefault();
      const next = tabs[(n + tabs.length) % tabs.length]!;
      onChange(next.id);
      requestAnimationFrame(() => list.current?.querySelector<HTMLElement>(`[data-tab="${next.id}"]`)?.focus());
    };
    if (e.key === "ArrowRight" || e.key === "ArrowDown") go(i + 1);
    else if (e.key === "ArrowLeft" || e.key === "ArrowUp") go(i - 1);
    else if (e.key === "Home") go(0);
    else if (e.key === "End") go(tabs.length - 1);
  };
  return (
    <div ref={list} role="tablist" aria-label={label} onKeyDown={onKeyDown} className="flex gap-1 overflow-x-auto border-b border-line [scrollbar-width:thin]">
      {tabs.map((t) => (
        <button
          key={t.id}
          type="button"
          role="tab"
          data-tab={t.id}
          id={panelId ? tabId(panelId, t.id) : undefined}
          aria-selected={value === t.id}
          aria-controls={panelId}
          tabIndex={value === t.id ? 0 : -1}
          onClick={() => onChange(t.id)}
          className={clsx(
            "relative -mb-px shrink-0 whitespace-nowrap px-3 pb-[var(--d-tab-bottom)] pt-[var(--d-tab-top)] text-sm font-medium focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent",
            "after:absolute after:inset-x-2 after:-bottom-px after:h-[3px] after:rounded-t-full after:content-['']",
            value === t.id ? "text-fg after:bg-accent" : "text-fg-muted hover:text-fg after:bg-transparent hover:after:bg-line",
          )}
        >
          {t.label}
          {t.mark && <>{" "}<span className="text-xs text-bad">{t.mark}</span></>}
        </button>
      ))}
    </div>
  );
}
