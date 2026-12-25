import { clsx } from "clsx";
import { useRef } from "react";
import type { KeyboardEvent } from "react";
import type { LucideIcon } from "lucide-react";

export type SegmentedOption<T extends string> = {
  value: T;
  label: string;
  icon?: LucideIcon;
  count?: number;
  /** Tooltip; defaults to the label when only the icon shows. */
  title?: string;
  disabled?: boolean;
};

/**
 * One choice of a few, shown side by side: a radio group with one tab stop, arrow keys move and choose. sm follows
 * the page's control height (32 px, 28 px compact); xs is 28 px for toolbars and docks. `iconOnly` hides the labels,
 * which still name the options and show as tooltips.
 */
export function SegmentedControl<T extends string>({
  label,
  labelledBy,
  value,
  options,
  onChange,
  size = "sm",
  iconOnly,
  className,
}: {
  label?: string;
  labelledBy?: string;
  value: T;
  options: SegmentedOption<T>[];
  onChange: (v: T) => void;
  size?: "sm" | "xs";
  iconOnly?: boolean;
  className?: string;
}) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const checked = options.findIndex((o) => o.value === value && !o.disabled);
  const stop = checked >= 0 ? checked : options.findIndex((o) => !o.disabled);
  const choose = (i: number) => {
    onChange(options[i]!.value);
    refs.current[i]?.focus();
  };
  const step = (from: number, dir: 1 | -1) => {
    const n = options.length;
    for (let k = 1, i = from; k <= n; k++) {
      i = (i + dir + n) % n;
      if (!options[i]!.disabled) return choose(i);
    }
  };
  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>, i: number) => {
    const key = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key] as 1 | -1 | undefined;
    if (key) step(i, key);
    else if (e.key === "Home") step(-1, 1);
    else if (e.key === "End") step(options.length, -1);
    else return;
    e.preventDefault();
  };
  return (
    <div
      role="radiogroup"
      aria-label={label}
      aria-labelledby={labelledBy}
      className={clsx(
        "inline-flex w-fit max-w-full shrink-0 items-center gap-0.5 overflow-x-auto rounded-control bg-surface-2 p-0.5",
        className,
      )}
    >
      {options.map((o, i) => {
        const on = i === checked;
        const Icon = o.icon;
        return (
          <button
            key={o.value}
            ref={(el) => {
              refs.current[i] = el;
            }}
            type="button"
            role="radio"
            aria-checked={on}
            aria-label={iconOnly ? o.label : undefined}
            title={o.title ?? (iconOnly ? o.label : undefined)}
            disabled={o.disabled}
            tabIndex={i === stop ? 0 : -1}
            onClick={() => onChange(o.value)}
            onKeyDown={(e) => onKeyDown(e, i)}
            className={clsx(
              "inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-[calc(var(--radius-control)-2px)] font-medium transition-colors",
              "focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-50",
              size === "xs" ? "h-6" : "h-[calc(var(--d-control)-0.25rem)]",
              iconOnly ? "aspect-square" : size === "xs" ? "px-2 text-xs" : "px-[var(--d-field-x)] text-sm",
              on ? "bg-surface text-fg shadow-xs" : "text-fg-muted hover:text-fg",
            )}
          >
            {Icon && <Icon aria-hidden className={size === "xs" ? "size-3.5" : "size-4"} />}
            {!iconOnly && o.label}
            {!iconOnly && o.count !== undefined && <span className="tabular-nums text-fg-muted">{o.count}</span>}
          </button>
        );
      })}
    </div>
  );
}
