/** The list that opens at the cursor after "/" or "{". */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { clsx } from "clsx";
import type { ReportDocument } from "../api/schemas";
import { useOT } from "../text";
import { insertValue } from "./commands";
import { blockMenu } from "./insert";
import { valueName } from "./names";
import type { Editor } from "./useEditor";

export function SuggestList({ ed, doc }: { ed: Editor; doc: ReportDocument }) {
  const t = useOT();
  const s = ed.suggest;
  const list = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState(0);
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null);
  const items = useMemo(() => {
    if (!s) return [];
    const drop = { from: s.from, to: s.to };
    const q = s.query.toLowerCase();
    const all = s.kind === "block"
      ? blockMenu(t, ed, (st, d) => (d?.(st.tr.delete(drop.from, drop.to)), true)).map((x) => ({ key: x.key, label: x.label, note: x.hint ?? "", icon: x.icon, pick: x.onSelect }))
      : Object.keys(doc.values).map((code) => ({
        key: code,
        label: valueName(t, code, doc),
        note: doc.values[code]!,
        icon: undefined,
        pick: () => void ed.run((st, d) => insertValue(code)(st.apply(st.tr.delete(drop.from, drop.to)), d && ((tr) => {
          const both = st.tr.delete(drop.from, drop.to);
          for (const step of tr.steps) both.step(step);
          d(both.scrollIntoView());
        }))),
      })).sort((a, b) => a.label.localeCompare(b.label));
    return all.filter((x) => `${x.label} ${x.key}`.toLowerCase().includes(q));
  }, [s?.kind, s?.query, s?.from, s?.to, doc, t, ed.view]); // eslint-disable-line react-hooks/exhaustive-deps
  const open = !!s && items.length > 0;
  useEffect(() => setAt(0), [s?.query, s?.kind, s?.from]);
  useLayoutEffect(() => {
    if (!open || !ed.view) return setPlace(null);
    const c = ed.view.coordsAtPos(s!.from);
    const h = list.current?.offsetHeight ?? 280;
    setPlace({ left: Math.max(8, Math.min(c.left, window.innerWidth - 328)), top: c.bottom + 6 + h > window.innerHeight ? Math.max(8, c.top - h - 6) : c.bottom + 6 });
  }, [open, s?.from, items.length, ed.view]); // eslint-disable-line react-hooks/exhaustive-deps
  ed.suggestKeys.current = !open ? null : (e) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") setAt((at + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length);
    else if (e.key === "Enter" || e.key === "Tab") items[at]?.pick();
    else if (e.key === "Escape") ed.dismissSuggest();
    else return false;
    e.preventDefault();
    return true;
  };
  useEffect(() => {
    list.current?.querySelector("[aria-selected=true]")?.scrollIntoView?.({ block: "nearest" });
  }, [at]);
  if (!open) return null;
  return createPortal(
    <div ref={list} role="listbox" aria-label={t(s!.kind === "block" ? "insert" : "insertValue")} style={{ position: "fixed", left: place?.left ?? -9999, top: place?.top ?? 0 }} className="z-50 max-h-72 w-80 overflow-y-auto rounded-lg border border-line bg-surface p-1 shadow-card">
      {items.map((x, i) => (
        <div
          key={x.key}
          role="option"
          aria-selected={i === at}
          onMouseDown={(e) => {
            e.preventDefault();
            x.pick();
          }}
          onMouseMove={() => setAt(i)}
          className={clsx("flex cursor-pointer items-center gap-2.5 rounded-md px-2.5 py-1.5 text-sm text-fg", i === at && "bg-accent-soft")}
        >
          {x.icon && <x.icon aria-hidden className="size-4 shrink-0 text-fg-muted" />}
          <span className="min-w-0 flex-1">{x.label}</span>
          {x.note && <span className="max-w-32 truncate text-xs text-fg-muted">{x.note}</span>}
        </div>
      ))}
    </div>,
    document.body,
  );
}
