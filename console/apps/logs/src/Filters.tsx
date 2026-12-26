import { forwardRef, useEffect, useImperativeHandle, useRef, useState, type RefObject } from "react";
import { clsx } from "clsx";
import { CalendarRange, ChevronDown, Search, X } from "lucide-react";
import { formatNumber, inputZone, useDisplayZone } from "@openkaldera/app-sdk";
import { LOG_LEVELS, useDebounced, type LogLevel } from "@openkaldera/sdk";
import { Button, Checkbox, Input } from "@openkaldera/ui";
import { SeriesGlyph } from "./glyphs";
import { levelOn, PRESETS, rangeProblem, resolveRange, toggleLevel, type LevelCounts, type Range } from "./model";
import { levelLabel, rangePhrase, useLogsT } from "./text";

const seg = (on: boolean) =>
  clsx(
    "inline-flex h-8 items-center gap-1.5 whitespace-nowrap px-2.5 text-sm tabular-nums focus-visible:relative focus-visible:outline-2 focus-visible:outline-accent",
    on ? "bg-accent-soft font-semibold text-accent" : "text-fg hover:bg-surface-2",
  );

const chip = (on: boolean) =>
  clsx(
    "inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-lg border px-2.5 text-sm font-medium transition-colors",
    on ? "border-accent bg-accent-soft text-fg" : "border-line text-fg-muted hover:bg-surface-2 hover:text-fg",
  );

/** Closes an open <details> popover on a click outside it or on Escape. */
function useDismiss(ref: RefObject<HTMLDetailsElement | null>) {
  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      const d = ref.current;
      if (d?.open && !d.contains(e.target as Node)) d.open = false;
    };
    const onKey = (e: KeyboardEvent) => {
      const d = ref.current;
      if (e.key === "Escape" && d?.open && d.contains(document.activeElement)) {
        d.open = false;
        d.querySelector("summary")?.focus();
      }
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [ref]);
}

export function RangePicker({ range, onChange }: { range: Range; onChange: (r: Range) => void }) {
  const t = useLogsT();
  const custom = useRef<HTMLDetailsElement>(null);
  useDismiss(custom);
  return (
    <div role="group" aria-label={t("rangeLabel")} className="flex items-center">
      <div className="inline-flex overflow-hidden rounded-s-lg border border-line">
        {PRESETS.map((p) => {
          const on = range.kind === "preset" && range.preset === p.id;
          return (
            <button key={p.id} type="button" aria-pressed={on} onClick={() => onChange({ kind: "preset", preset: p.id })} className={seg(on)}>
              {t(`preset_${p.id}`)}
            </button>
          );
        })}
      </div>
      <details ref={custom} className="relative">
        <summary
          className={clsx(
            seg(range.kind === "custom"),
            "-ms-px cursor-pointer list-none rounded-e-lg border border-line [&::-webkit-details-marker]:hidden",
          )}
        >
          <CalendarRange aria-hidden className="size-4" />
          <span className="max-w-56 truncate">{range.kind === "custom" ? rangePhrase(t, range) : t("presetCustom")}</span>
        </summary>
        <div className="absolute start-0 z-30 mt-1 w-max max-w-[calc(100vw-2rem)] rounded-lg border border-line bg-surface p-[min(0.75rem,var(--d-pad))] shadow-card max-sm:fixed max-sm:inset-x-4 max-sm:w-auto">
          <CustomRange
            range={range}
            onApply={(r) => {
              onChange(r);
              if (custom.current) custom.current.open = false;
            }}
          />
        </div>
      </details>
    </div>
  );
}

function CustomRange({ range, onApply }: { range: Range; onApply: (r: Range) => void }) {
  const t = useLogsT();
  const zone = inputZone(useDisplayZone());
  const initial = () => {
    const r = resolveRange(range, Date.now());
    return { start: zone.show(r.start), end: range.kind === "custom" && range.end === null ? "" : zone.show(r.end) };
  };
  const [v, setV] = useState(initial);
  const key = JSON.stringify(range);
  useEffect(() => setV(initial()), [key, zone.zone]); // eslint-disable-line react-hooks/exhaustive-deps
  const start = zone.read(v.start);
  const end = v.end ? zone.read(v.end) : Date.now();
  const problem = Number.isNaN(start) ? "reversed" : rangeProblem(start, end);
  return (
    <form
      className="flex flex-wrap items-end gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (problem) return;
        onApply({ kind: "custom", start: new Date(start).toISOString(), end: v.end ? new Date(end).toISOString() : null });
      }}
    >
      <label className="flex flex-col gap-1 text-xs font-medium text-fg max-sm:w-full">
        {zone.label(t("customStart"))}
        <Input type="datetime-local" value={v.start} onChange={(e) => setV({ ...v, start: e.target.value })} className="w-auto max-sm:w-full" invalid={!!problem} />
      </label>
      <label className="flex flex-col gap-1 text-xs font-medium text-fg max-sm:w-full">
        <span>
          {zone.label(t("customEnd"))} <span className="font-normal text-fg-muted">({t("customEndHint")})</span>
        </span>
        <Input type="datetime-local" value={v.end} onChange={(e) => setV({ ...v, end: e.target.value })} className="w-auto max-sm:w-full" invalid={!!problem} />
      </label>
      <Button type="submit" size="sm" disabled={!!problem}>
        {t("applyRange")}
      </Button>
      {problem && (
        <span role="alert" className="basis-full text-xs text-bad">
          {problem === "tooLong" ? t("rangeTooLong") : t("rangeReversed")}
        </span>
      )}
    </form>
  );
}

/** Which levels are shown, each with its count; pressing one hides or shows it. */
export function LevelChips({ levels, counts, onChange }: { levels: LogLevel[]; counts: LevelCounts | null; onChange: (l: LogLevel[]) => void }) {
  const t = useLogsT();
  return (
    <div role="group" aria-label={t("levels")} className="inline-flex overflow-hidden rounded-lg border border-line">
      {LOG_LEVELS.map((l) => {
        const on = levelOn(levels, l);
        return (
          <button
            key={l}
            type="button"
            aria-pressed={on}
            title={levelLabel(t, l)}
            onClick={() => onChange(toggleLevel(levels, l))}
            className={clsx(
              "inline-flex h-8 items-center gap-1.5 border-line px-2 text-xs tabular-nums [&:not(:first-child)]:border-s focus-visible:relative focus-visible:outline-2 focus-visible:outline-accent",
              on ? "bg-surface text-fg" : "bg-surface-2 text-fg-subtle line-through",
            )}
          >
            <SeriesGlyph by="level" k={l} size={10} className={clsx(!on && "opacity-40")} />
            <span className="sr-only 2xl:not-sr-only">{levelLabel(t, l)}</span>
            {counts && <span className={clsx(on ? "text-fg-muted" : "")}>{formatNumber(counts[l])}</span>}
          </button>
        );
      })}
    </div>
  );
}

export type PickerText = { legend: string; all: string; some: (count: number) => string; none: string };

/** A multi-select of names (services, stations) as a dropdown of checkboxes; none selected means all. */
export function NamePicker({ all, selected, onChange, text, className }: { all: string[]; selected: string[]; onChange: (s: string[]) => void; text: PickerText; className?: string }) {
  const names = [...new Set([...all, ...selected])].sort();
  const toggle = (s: string, on: boolean) => onChange(on ? [...selected, s].sort() : selected.filter((x) => x !== s));
  const ref = useRef<HTMLDetailsElement>(null);
  useDismiss(ref);
  return (
    <details ref={ref} className={clsx("group relative", className)}>
      <summary className={clsx(chip(selected.length > 0), "cursor-pointer list-none [&::-webkit-details-marker]:hidden")}>
        <span className="max-w-40 truncate">{selected.length === 0 ? text.all : selected.length <= 2 ? selected.join(", ") : text.some(selected.length)}</span>
        <ChevronDown aria-hidden className="size-4 transition-transform group-open:rotate-180" />
      </summary>
      <div className="absolute start-0 z-30 mt-1 max-h-80 w-64 overflow-y-auto rounded-lg border border-line bg-surface p-2 shadow-card">
        <fieldset>
          <legend className="sr-only">{text.legend}</legend>
          {names.length === 0 ? (
            <p className="p-1 text-sm text-fg-muted">{text.none}</p>
          ) : (
            <ul className="flex flex-col gap-1">
              {names.map((s) => (
                <li key={s} className="rounded px-1 py-0.5 hover:bg-surface-2">
                  <Checkbox checked={selected.includes(s)} onChange={(on) => toggle(s, on)}>
                    <span className="font-mono text-xs">{s}</span>
                  </Checkbox>
                </li>
              ))}
            </ul>
          )}
        </fieldset>
        {selected.length > 0 && (
          <Button size="sm" variant="ghost" className="mt-1 w-full" onClick={() => onChange([])}>
            {text.all}
          </Button>
        )}
      </div>
    </details>
  );
}

/**
 * A text field written to the URL after typing pauses. A change of the URL from elsewhere (a link, Back) is shown
 * in the field; the field's own writes are not echoed back into it. Enter writes at once.
 */
export const DebouncedField = forwardRef<
  HTMLInputElement,
  { label: string; placeholder: string; value: string; onCommit: (v: string) => void; mono?: boolean; search?: boolean; className?: string; shortcut?: string }
>(function DebouncedField({ label, placeholder, value, onCommit, mono, search, className, shortcut }, ref) {
  const t = useLogsT();
  const input = useRef<HTMLInputElement>(null);
  useImperativeHandle(ref, () => input.current!);
  const [text, setText] = useState(value);
  const written = useRef(value);
  const debounced = useDebounced(text.trim(), 400);
  const commit = (v: string) => {
    if (v !== written.current) {
      written.current = v;
      onCommit(v);
    }
  };
  useEffect(() => {
    if (value !== written.current) {
      written.current = value;
      setText(value);
    }
  }, [value]);
  useEffect(() => commit(debounced), [debounced]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className={clsx("relative", className)}>
      {search && <Search aria-hidden className="pointer-events-none absolute start-2.5 top-1/2 size-4 -translate-y-1/2 text-fg-subtle" />}
      <Input
        ref={input}
        aria-label={label}
        aria-keyshortcuts={shortcut}
        type="text"
        value={text}
        placeholder={placeholder}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") commit(text.trim());
          if (e.key === "Escape" && text) {
            e.stopPropagation();
            setText("");
          }
        }}
        className={clsx("h-8", search && "ps-8", mono && "font-mono text-xs", (text || shortcut) && "pe-8")}
      />
      {text ? (
        <button
          type="button"
          aria-label={`${t("clearFilters")}: ${label}`}
          onClick={() => {
            setText("");
            input.current?.focus();
          }}
          className="absolute end-1.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-fg-muted hover:bg-surface-2 hover:text-fg"
        >
          <X aria-hidden className="size-4" />
        </button>
      ) : (
        shortcut && (
          <kbd aria-hidden className="pointer-events-none absolute end-2 top-1/2 -translate-y-1/2 rounded border border-line px-1 font-mono text-xs text-fg-subtle">
            {shortcut}
          </kbd>
        )
      )}
    </div>
  );
});
