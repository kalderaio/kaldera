import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { Search } from "lucide-react";
import { appText, categoryLabel } from "@openkaldera/app-sdk";
import { useT } from "@openkaldera/i18n";
import { STATUS_LABEL, useStationStatus } from "@openkaldera/sdk";
import { inboxMessages } from "./inbox/messages";
import { shellMessages } from "./messages";
import type { AppRegistry } from "./registry";
import { appFields, rank, type SearchField } from "./search";

type Item = { id: string; label: string; hint: string; to: string; fields: SearchField[] };

/** ⌘K search across every app, every app's pages and every station. */
export function CommandPalette({ open, onClose, registry }: { open: boolean; onClose: () => void; registry: AppRegistry }) {
  const t = useT(shellMessages);
  const ti = useT(inboxMessages);
  const navigate = useNavigate();
  const stations = useStationStatus();
  const opener = useRef<Element | null>(null);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const items = useMemo<Item[]>(() => {
    const out: Item[] = [];
    for (const a of registry.apps) {
      out.push({ id: `app:${a.summary.id}`, label: a.summary.name, hint: categoryLabel(a.summary.category), to: a.summary.basePath, fields: appFields(a.summary) });
      if (a.kind === "builtin") {
        for (const n of a.def.navigation ?? []) {
          if ((n.type === undefined || n.type === "link") && "path" in n && n.path !== "") {
            const page = appText(a.def, n.text);
            out.push({
              id: `page:${a.summary.id}:${n.path}`,
              label: `${a.summary.name}: ${page}`,
              hint: t("page"),
              to: `${a.summary.basePath}/${n.path}`,
              // The page's own name counts most, so "users" finds the Users page before apps that mention users.
              fields: [{ text: page, weight: 0.95, loose: true }, { text: a.summary.name, weight: 0.6, loose: true }, { text: a.summary.id, weight: 0.4 }, { text: t("page"), weight: 0.1 }],
            });
          }
        }
      }
    }
    out.push({
      id: "shell:inbox",
      label: ti("inbox"),
      hint: t("page"),
      to: "/inbox",
      fields: [{ text: ti("inbox"), weight: 1, loose: true }, { text: "inbox notifications notifikasi history riwayat", weight: 0.5, loose: true }],
    });
    for (const s of stations.data?.stations ?? []) {
      const hint = t("stationHint", { status: STATUS_LABEL[s.status]() });
      out.push({
        id: `station:${s.station_id}`,
        label: s.station_id,
        hint,
        to: `/stations/${encodeURIComponent(s.station_id)}`,
        fields: [{ text: s.station_id, weight: 1 }, { text: hint, weight: 0.3 }],
      });
    }
    return query.trim() === "" ? out : rank(out, query, (i) => i.fields);
  }, [query, stations.data, registry, t, ti]);

  useEffect(() => {
    if (open) {
      opener.current = document.activeElement;
      setQuery("");
      setActive(0);
      requestAnimationFrame(() => inputRef.current?.focus());
    } else if (opener.current instanceof HTMLElement) {
      // Focus returns to whatever opened the palette (WAI-ARIA dialog pattern).
      opener.current.focus();
      opener.current = null;
    }
  }, [open]);

  useEffect(() => setActive(0), [query]);

  if (!open) return null;

  const choose = (item: Item | undefined) => {
    if (!item) return;
    navigate(item.to);
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/40 px-4 pt-[12vh]" onMouseDown={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t("searchConsole")}
        className="w-full max-w-xl overflow-hidden rounded-xl border border-line bg-surface shadow-2xl"
        onMouseDown={(e) => e.stopPropagation()}
      >
        {/* A large borderless field; its focus shows as an accent edge along the bottom of this row. */}
        <div className="flex items-center gap-3 border-b border-line px-5 focus-within:shadow-[inset_0_-2px_0_var(--c-accent)]">
          <Search aria-hidden className="size-5 shrink-0 text-fg-muted" />
          <input
            ref={inputRef}
            role="combobox"
            aria-label={t("searchConsole")}
            aria-autocomplete="list"
            aria-expanded="true"
            aria-controls="palette-results"
            aria-activedescendant={items[active] ? `palette-${items[active].id}` : undefined}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setActive((a) => Math.min(a + 1, items.length - 1));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setActive((a) => Math.max(a - 1, 0));
              } else if (e.key === "Enter") {
                // Closing returns focus to the opener; without this the same Enter would activate it and reopen.
                e.preventDefault();
                choose(items[active]);
              } else if (e.key === "Escape") {
                onClose();
              } else if (e.key === "Tab") {
                // The palette is modal: keep focus in the search field.
                e.preventDefault();
              }
            }}
            placeholder={t("paletteHint")}
            className="h-14 min-w-0 flex-1 bg-transparent text-base text-fg placeholder:text-fg-subtle focus-visible:outline-none"
          />
          <kbd aria-hidden className="rounded border border-line px-1.5 py-0.5 text-xs text-fg-muted">Esc</kbd>
        </div>
        <p role="status" aria-live="polite" className="sr-only">
          {t("paletteResults", { count: items.length })}
        </p>
        <ul id="palette-results" role="listbox" aria-label={t("searchConsole")} className="max-h-80 overflow-auto p-2">
          {items.length === 0 && (
            <li role="presentation" className="flex flex-col items-center gap-1 px-3 py-8 text-center">
              <Search aria-hidden className="size-6 text-fg-subtle" />
              <span className="text-sm font-medium text-fg">{t("noPaletteMatches")}</span>
              <span className="text-xs text-fg-muted">{t("paletteEmptyHint")}</span>
            </li>
          )}
          {items.map((item, i) => (
            <li
              key={item.id}
              id={`palette-${item.id}`}
              role="option"
              aria-selected={i === active}
              onMouseEnter={() => setActive(i)}
              onClick={() => choose(item)}
              className={`flex min-h-11 cursor-pointer items-center justify-between gap-3 rounded-lg border-s-2 px-3 py-2 text-sm ${i === active ? "border-accent bg-accent-soft text-fg" : "border-transparent text-fg hover:bg-surface-2"}`}
            >
              <span className="font-medium">{item.label}</span>
              <span className="text-xs text-fg-muted">{item.hint}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
