/** The event type as a dropdown with a searchable list, keyboard-driven like a listbox (↑/↓, Enter, Escape). */
import { useId, useMemo, useRef, useState } from "react";
import clsx from "clsx";
import { Check, ChevronDown } from "lucide-react";
import { useLocale, useT } from "@openkaldera/app-sdk";
import { inputClass } from "@openkaldera/ui";
import { typeInfo, type EventType } from "../api";
import { pickerMessages } from "../messages";
import { Popover } from "../shared/Popover";

export function TypeSelect({ types, value, onChange, disabled, label }: { types: EventType[]; value: string; onChange: (code: string) => void; disabled?: boolean; label: string }) {
  const t = useT(pickerMessages);
  const locale = useLocale();
  const listId = useId();
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const offered = useMemo(() => types.filter((x) => x.active || x.code === value).sort((a, b) => a.sort - b.sort || a.code.localeCompare(b.code)), [types, value]);
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? offered.filter((x) => `${x.code} ${x.name_en} ${x.name_id}`.toLowerCase().includes(q)) : offered;
  }, [offered, query]);
  const cur = value ? typeInfo(types, value, locale) : null;

  const show = () => {
    setQuery("");
    setActive(Math.max(0, offered.findIndex((x) => x.code === value)));
    setOpen(true);
  };
  const choose = (code: string) => {
    onChange(code);
    setOpen(false);
  };

  return (
    <div className="relative">
      <button
        ref={button}
        type="button"
        disabled={disabled}
        aria-label={`${label}: ${cur ? `${value}, ${cur.name}` : t("typeNone")}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => (open ? setOpen(false) : show())}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            show();
          }
        }}
        className={clsx(inputClass, "flex items-center gap-2 text-start disabled:cursor-not-allowed")}
      >
        {cur ? (
          <>
            <span aria-hidden className="size-2.5 shrink-0 rounded-full" style={{ backgroundColor: cur.color }} />
            <span className="font-semibold text-fg">{value}</span>
            <span className="min-w-0 flex-1 truncate text-fg-muted">{cur.name}</span>
          </>
        ) : (
          <span className="flex-1 text-fg-muted">{t("typeNone")}</span>
        )}
        <ChevronDown aria-hidden className="size-4 shrink-0 text-fg-muted" />
      </button>
      <Popover open={open} onClose={() => setOpen(false)} anchor={button} label={label} className="w-full min-w-64 p-1.5">
        <input
          className={clsx(inputClass, "mb-1.5")}
          role="combobox"
          aria-label={t("typeSearch")}
          aria-controls={listId}
          aria-expanded
          aria-activedescendant={shown[active] ? `${listId}-${shown[active]!.code}` : undefined}
          placeholder={t("typeSearch")}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setActive(0);
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") setActive((i) => Math.min(shown.length - 1, i + 1));
            else if (e.key === "ArrowUp") setActive((i) => Math.max(0, i - 1));
            else if (e.key === "Enter" && shown[active]) choose(shown[active]!.code);
            else return;
            e.preventDefault();
          }}
        />
        <ul id={listId} role="listbox" aria-label={label} className="max-h-72 overflow-y-auto">
          {shown.map((x, i) => {
            const info = typeInfo(types, x.code, locale);
            const on = x.code === value;
            return (
              <li
                key={x.code}
                id={`${listId}-${x.code}`}
                role="option"
                aria-selected={on}
                onPointerEnter={() => setActive(i)}
                onClick={() => choose(x.code)}
                className={clsx("flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-sm", i === active && "bg-surface-2")}
              >
                <span aria-hidden className="size-2.5 shrink-0 rounded-full" style={{ backgroundColor: x.color }} />
                <span className="w-24 shrink-0 truncate font-semibold text-fg" title={x.code}>{x.code}</span>
                <span className="min-w-0 flex-1 truncate text-fg-muted">{info.name}</span>
                <Check aria-hidden className={clsx("size-4 shrink-0 text-accent", !on && "invisible")} />
              </li>
            );
          })}
          {shown.length === 0 && <li className="px-2 py-1.5 text-sm text-fg-muted">{t("typeNoMatch")}</li>}
        </ul>
      </Popover>
    </div>
  );
}
