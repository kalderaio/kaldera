import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ChangeEvent, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { clsx } from "clsx";
import { Check, ChevronDown } from "lucide-react";
import { format } from "@openkaldera/i18n";
import { uiMessages } from "./messages";
import { focusables } from "./overlay/focus";
import { fieldClass, fieldClassXs, inputClass } from "./primitives/Field";

export type PickOption = { value: string; label: string; disabled?: boolean; color?: string };

/** Above this many options a list gets a search box. */
export const SEARCH_FROM = 12;
const MAX_ROWS = 200;

/** Whether every word of the query is somewhere in the text. */
export const textMatches = (query: string, text: string) => {
  const t = text.toLowerCase();
  return query.toLowerCase().split(/\s+/).every((w) => t.includes(w));
};

const matching = <T extends PickOption>(options: T[], query: string) => (query.trim() ? options.filter((o) => textMatches(query, `${o.label} ${o.value}`)) : options);

/** The first few names, and how many more there are. */
export const shortList = (names: string[], max = 6) => (names.length > max ? `${names.slice(0, max).join(", ")} +${names.length - max}` : names.join(", "));

/** A search box over a list or table, shown only when it is long enough to need one. */
export function ListFilter({ count, value, onChange, label, className }: { count: number; value: string; onChange: (q: string) => void; label?: string; className?: string }) {
  if (count <= SEARCH_FROM && !value) return null;
  const name = label ?? format(uiMessages, "pickSearch");
  return <input type="search" aria-label={name} placeholder={name} value={value} onChange={(e) => onChange(e.target.value)} className={clsx(fieldClassXs, "w-48 max-w-full", className)} />;
}

/** On the page body, so that neither a scrolling panel clips it nor a surrounding label reacts to clicks in it. */
function Panel({ anchor, onClose, children, ...dialog }: { anchor: RefObject<HTMLElement | null>; onClose: () => void; children: ReactNode; role?: "dialog"; "aria-label"?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  const [pos, setPos] = useState<{ left: number; top: number; minWidth: number } | null>(null);
  useLayoutEffect(() => {
    const place = () => {
      const a = anchor.current?.getBoundingClientRect();
      const el = ref.current;
      if (!a || !el) return;
      const { clientWidth: vw, clientHeight: vh } = document.documentElement;
      const below = a.bottom + 4 + el.offsetHeight <= vh - 8 || a.top < vh - a.bottom;
      setPos({
        left: Math.max(8, Math.min(a.left, vw - Math.max(el.offsetWidth, a.width) - 8)),
        top: Math.max(8, below ? a.bottom + 4 : a.top - 4 - el.offsetHeight),
        minWidth: a.width,
      });
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [anchor]);
  // Only once placed: a browser does not focus what is still hidden.
  const placed = pos !== null;
  useLayoutEffect(() => {
    if (placed) focusables(ref.current)[0]?.focus();
  }, [placed]);
  useEffect(() => {
    // The menu this may sit in would take a press in the panel for one outside itself, and close.
    const el = ref.current;
    const stop = (e: Event) => e.stopPropagation();
    el?.addEventListener("pointerdown", stop);
    return () => el?.removeEventListener("pointerdown", stop);
  }, []);
  useEffect(() => {
    const down = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node) && !anchor.current?.contains(e.target as Node)) close.current();
    };
    document.addEventListener("pointerdown", down, true);
    return () => document.removeEventListener("pointerdown", down, true);
  }, [anchor]);
  return createPortal(
    <div
      {...dialog}
      ref={ref}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.key === "Tab" && dialog.role) {
          const items = focusables(ref.current);
          const at = items.indexOf(document.activeElement as HTMLElement) + (e.shiftKey ? -1 : 1);
          items[(at + items.length) % items.length]?.focus();
          e.preventDefault();
          return;
        }
        if (e.key !== "Escape" && e.key !== "Tab") return;
        e.preventDefault();
        e.stopPropagation();
        close.current();
        anchor.current?.focus();
      }}
      style={pos ?? { left: 0, top: 0, visibility: "hidden" }}
      className="fixed z-[70] flex max-h-[min(24rem,calc(100dvh-1rem))] w-64 max-w-[calc(100vw-1rem)] flex-col rounded-xl border border-line bg-surface p-1.5 text-start shadow-xl"
    >
      {children}
    </div>,
    document.body,
  );
}

const Swatch = ({ color }: { color?: string }) => (color ? <span aria-hidden className="size-2.5 shrink-0 rounded-full" style={{ background: color }} /> : null);

const More = ({ hidden }: { hidden: number }) => (hidden > 0 ? <p className="px-2 py-1.5 text-xs text-fg-muted">{format(uiMessages, "pickMore", { count: hidden })}</p> : null);

type Look = { id?: string; disabled?: boolean; className?: string; width?: "full" | "auto"; fieldSize?: "sm" | "xs"; "aria-label"?: string; "aria-labelledby"?: string; "aria-describedby"?: string; "aria-invalid"?: boolean | "true" | "false" };

const look = ({ width, fieldSize, className }: Look) =>
  clsx(fieldSize === "xs" ? fieldClassXs : fieldClass, "inline-flex items-center gap-1.5 text-start", width === "auto" ? "max-w-64" : "w-full", className);

/** What `Select` becomes when it has many options. */
export function SearchSelect({ options, value, onChange, placeholder, width, fieldSize, className, title, ...aria }: Look & { options: PickOption[]; value: string; onChange?: (e: ChangeEvent<HTMLSelectElement>) => void; placeholder?: string; title?: string }) {
  const listId = useId();
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const found = useMemo(() => matching(options, query), [options, query]);
  const current = options.find((o) => o.value === value);
  const start = Math.max(0, Math.min(active - MAX_ROWS / 2, found.length - MAX_ROWS));
  const shown = found.slice(start, start + MAX_ROWS);

  useEffect(() => {
    if (open) list.current?.querySelector("[data-active]")?.scrollIntoView?.({ block: "nearest" });
  }, [open, active]);

  const show = (typed = "") => {
    setQuery(typed);
    setActive(typed ? 0 : Math.max(0, options.findIndex((o) => o.value === value)));
    setOpen(true);
  };
  const choose = (o: PickOption | undefined) => {
    if (!o || o.disabled) return;
    setOpen(false);
    button.current?.focus();
    const target = { value: o.value } as HTMLSelectElement;
    if (o.value !== value) onChange?.({ target, currentTarget: target } as ChangeEvent<HTMLSelectElement>);
  };
  const onKey = (e: KeyboardEvent) => {
    const step: Record<string, number> = { ArrowDown: active + 1, ArrowUp: active - 1, PageDown: active + 10, PageUp: active - 10 };
    if (e.key in step) setActive(Math.max(0, Math.min(found.length - 1, step[e.key]!)));
    else if (e.key === "Enter") choose(found[active]);
    else return;
    e.preventDefault();
  };
  const label = aria["aria-label"];
  return (
    <>
      <button
        {...aria}
        ref={button}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        title={title ?? current?.label}
        onClick={() => (open ? setOpen(false) : show())}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" || e.key === "ArrowUp") show();
          else if (e.key.length === 1 && e.key !== " " && !e.ctrlKey && !e.metaKey && !e.altKey) show(e.key);
          else return;
          e.preventDefault();
        }}
        className={look({ width, fieldSize, className })}
      >
        <Swatch color={current?.color} />
        <span className={clsx("min-w-0 flex-1 truncate", !current && "text-fg-muted")}>{current?.label ?? placeholder ?? "\u00a0"}</span>
        <ChevronDown aria-hidden className="size-3.5 shrink-0 text-fg-muted" />
      </button>
      {open && (
        <Panel anchor={button} onClose={() => setOpen(false)}>
          <input
            role="combobox"
            aria-label={format(uiMessages, "pickSearch")}
            aria-controls={listId}
            aria-expanded
            aria-autocomplete="list"
            aria-activedescendant={found[active] ? `${listId}-${active}` : undefined}
            placeholder={format(uiMessages, "pickSearch")}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActive(0);
            }}
            onKeyDown={onKey}
            className={clsx(inputClass, "mb-1.5 shrink-0")}
          />
          <ul ref={list} id={listId} role="listbox" aria-label={label ?? format(uiMessages, "pickOptions")} className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
            {shown.map((o, k) => {
              const i = start + k;
              return (
                <li
                  key={o.value}
                  id={`${listId}-${i}`}
                  role="option"
                  aria-selected={o.value === value}
                  aria-disabled={o.disabled || undefined}
                  data-active={i === active ? "" : undefined}
                  onPointerMove={() => setActive(i)}
                  onClick={() => choose(o)}
                  className={clsx("flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm text-fg", i === active && "bg-surface-2", o.disabled ? "cursor-not-allowed opacity-50" : "cursor-pointer")}
                >
                  <Swatch color={o.color} />
                  <span className="min-w-0 flex-1 break-words">{o.label}</span>
                  <Check aria-hidden className={clsx("size-4 shrink-0 text-accent", o.value !== value && "invisible")} />
                </li>
              );
            })}
          </ul>
          {found.length === 0 && <p role="status" className="px-2 py-1.5 text-sm text-fg-muted">{format(uiMessages, "pickNone")}</p>}
          <More hidden={found.length - shown.length} />
        </Panel>
      )}
    </>
  );
}

/** Several of many, in the space of one field: the chosen ones on the button, the rest in a searchable checklist. */
export function MultiSelect({
  label,
  options,
  value,
  onChange,
  max = Infinity,
  min = 0,
  empty,
  width,
  fieldSize,
  className,
  disabled,
  ...aria
}: Omit<Look, "aria-label" | "aria-labelledby"> & {
  label: string;
  options: PickOption[];
  value: string[];
  onChange: (value: string[]) => void;
  max?: number;
  min?: number;
  /** What choosing none means, such as "All stations". */
  empty?: string;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [order, setOrder] = useState<PickOption[]>(options);
  const chosen = new Set(value);
  const byValue = new Map(options.map((o) => [o.value, o]));
  const live = order.map((o) => byValue.get(o.value)).filter((o) => o !== undefined);
  const found = matching(live, query);
  const shown = found.slice(0, MAX_ROWS);
  const names = value.map((v) => byValue.get(v)?.label ?? v);
  const count = format(uiMessages, "pickCount", { count: value.length, total: options.length });
  const inOrder = (next: Set<string>) => [...options.filter((o) => next.has(o.value)).map((o) => o.value), ...value.filter((v) => next.has(v) && !byValue.has(v))];

  const show = () => {
    setQuery("");
    setOrder(options.length > SEARCH_FROM ? [...options.filter((o) => chosen.has(o.value)), ...options.filter((o) => !chosen.has(o.value))] : options);
    setOpen(true);
  };
  const toggle = (v: string) => {
    const next = new Set(value);
    if (!next.delete(v)) next.add(v);
    if (next.size >= min && next.size <= max) onChange(inOrder(next));
  };
  const addable = found.filter((o) => !o.disabled && !chosen.has(o.value));
  const removable = found.filter((o) => !o.disabled && chosen.has(o.value));
  const small = "rounded px-1.5 py-1 font-medium text-link hover:underline disabled:cursor-not-allowed disabled:text-fg-subtle disabled:no-underline";
  return (
    <>
      <button
        {...aria}
        ref={button}
        type="button"
        disabled={disabled}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`${label}: ${names.length ? `${names.slice(0, 6).join(", ")}${names.length > 6 ? "…" : ""} (${count})` : (empty ?? count)}`}
        title={names.join(", ") || undefined}
        onClick={() => (open ? setOpen(false) : show())}
        className={look({ width, fieldSize, className })}
      >
        {value.slice(0, 4).map((v) => <Swatch key={v} color={byValue.get(v)?.color} />)}
        <span className={clsx("min-w-0 flex-1 truncate", !names.length && "text-fg-muted")}>{names.length ? names.join(", ") : (empty ?? format(uiMessages, "pickNothing"))}</span>
        {names.length > 0 && <span className="shrink-0 text-xs text-fg-muted">{`${value.length}/${options.length}`}</span>}
        <ChevronDown aria-hidden className="size-3.5 shrink-0 text-fg-muted" />
      </button>
      {open && (
        <Panel anchor={button} onClose={() => setOpen(false)} role="dialog" aria-label={label}>
          {options.length > SEARCH_FROM && (
            <input type="search" aria-label={format(uiMessages, "pickSearch")} placeholder={format(uiMessages, "pickSearch")} value={query} onChange={(e) => setQuery(e.target.value)} className={clsx(inputClass, "mb-1.5 shrink-0")} />
          )}
          <div className="flex shrink-0 items-center gap-1 px-0.5 pb-1 text-xs">
            <button type="button" className={small} disabled={addable.length === 0 || value.length + addable.length > max} onClick={() => onChange(inOrder(new Set([...value, ...addable.map((o) => o.value)])))}>
              {format(uiMessages, query ? "pickAllFound" : "pickAll")}
            </button>
            <button type="button" className={small} disabled={removable.length === 0 || value.length - removable.length < min} onClick={() => onChange(value.filter((v) => !removable.some((o) => o.value === v)))}>
              {format(uiMessages, query ? "pickClearFound" : "pickClear")}
            </button>
            <span role="status" className="ms-auto pe-1 text-fg-muted">{Number.isFinite(max) ? format(uiMessages, "pickCountMax", { count: value.length, max }) : count}</span>
          </div>
          <div role="group" aria-label={label} className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
            {shown.map((o) => {
              const on = chosen.has(o.value);
              const stuck = o.disabled || (on ? value.length <= min : value.length >= max);
              return (
                <label key={o.value} className={clsx("flex min-h-7 items-center gap-2 rounded-lg px-2 text-sm text-fg", stuck ? "opacity-50" : "cursor-pointer hover:bg-surface-2")}>
                  <input type="checkbox" checked={on} disabled={stuck} onChange={() => toggle(o.value)} className="size-4 shrink-0 accent-accent" />
                  <Swatch color={o.color} />
                  <span className="min-w-0 flex-1 break-words">{o.label}</span>
                </label>
              );
            })}
          </div>
          {found.length === 0 && <p role="status" className="px-2 py-1.5 text-sm text-fg-muted">{format(uiMessages, "pickNone")}</p>}
          <More hidden={found.length - shown.length} />
        </Panel>
      )}
    </>
  );
}
