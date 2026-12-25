import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { ArrowRight, CalendarCheck, FileText, Search, SquareCheck, Wrench, Zap, type LucideIcon } from "lucide-react";
import { useCurrentApp } from "@openkaldera/app-sdk";
import { usePlans, useSchedules, useTasks } from "../api/client";
import { PALETTE_PAGES } from "./navigation";
import { usePT } from "./text";
import { usePermissionsFor } from "./usePlanner";

type Item = { id: string; group: "actions" | "pages" | "tasks" | "plans" | "schedules"; label: string; hint: string; icon: LucideIcon; run: () => void };

const MAX_PER_GROUP = 6;

/**
 * The planner's command palette ("."): jump to any page, task, plan or schedule by typing part of its name, or start
 * an action. The console's own search (⌘K) finds apps and stations; this one knows the planner's work.
 */
export function CommandPalette({ open, onClose, onQuickAdd }: { open: boolean; onClose: () => void; onQuickAdd: () => void }) {
  const t = usePT();
  const navigate = useNavigate();
  const base = useCurrentApp()?.basePath ?? "/planner";
  const perms = usePermissionsFor();
  const tasks = useTasks();
  const plans = usePlans();
  const schedules = useSchedules();
  const opener = useRef<Element | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);

  const items = useMemo<Item[]>(() => {
    const go = (to: string) => () => navigate(to);
    const q = query.trim().toLowerCase();
    const hit = (...texts: string[]) => !q || texts.some((x) => x.toLowerCase().includes(q));
    const out: Item[] = [];
    if (perms.can("planner.tasks.create") && hit(t("quickAdd"), t("paletteNewTask"))) out.push({ id: "a:quick", group: "actions", label: t("paletteNewTask"), hint: "N", icon: Zap, run: onQuickAdd });
    if (perms.can("planner.plans.create") && hit(t("paletteNewPlan"))) out.push({ id: "a:plan", group: "actions", label: t("paletteNewPlan"), hint: "", icon: CalendarCheck, run: go(`${base}/plans?new=1`) });
    for (const p of PALETTE_PAGES) if (hit(t(p.text))) out.push({ id: `p:${p.path}`, group: "pages", label: t(p.text), hint: t("palettePage"), icon: ArrowRight, run: go(p.path ? `${base}/${p.path}` : base) });
    if (q) {
      const take = <T,>(list: T[] | undefined, match: (x: T) => boolean) => (list ?? []).filter(match).slice(0, MAX_PER_GROUP);
      for (const x of take(tasks.data, (x) => hit(x.title, x.stations.join(" "))))
        out.push({ id: `t:${x.id}`, group: "tasks", label: x.title, hint: t(`status_${x.status}`), icon: SquareCheck, run: go(`${base}/tasks/${encodeURIComponent(x.id)}`) });
      for (const p of take(plans.data, (p) => hit(p.title)))
        out.push({ id: `pl:${p.id}`, group: "plans", label: p.title, hint: t(`planStatus_${p.status}`), icon: FileText, run: go(`${base}/plans/${encodeURIComponent(p.id)}`) });
      for (const s of take(schedules.data, (s) => hit(s.title, s.station, s.site_id)))
        out.push({ id: `s:${s.id}`, group: "schedules", label: `${s.title} · ${s.station || s.site_id}`, hint: t(`mstate_${s.state}`), icon: Wrench, run: go(`${base}/maintenance/${encodeURIComponent(s.id)}`) });
    }
    return out;
  }, [query, tasks.data, plans.data, schedules.data, perms, t, base, navigate, onQuickAdd]);

  useEffect(() => {
    if (open) {
      opener.current = document.activeElement;
      setQuery("");
      setActive(0);
      requestAnimationFrame(() => input.current?.focus());
    } else if (opener.current instanceof HTMLElement) {
      opener.current.focus();
      opener.current = null;
    }
  }, [open]);
  useEffect(() => setActive(0), [query]);

  if (!open) return null;
  const choose = (item: Item | undefined) => {
    if (!item) return;
    onClose();
    item.run();
  };
  let lastGroup = "";
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/40 px-4 pt-[12vh]" onMouseDown={onClose}>
      <div role="dialog" aria-modal="true" aria-label={t("paletteTitle")} className="w-full max-w-xl overflow-hidden rounded-xl border border-line bg-surface shadow-2xl" onMouseDown={(e) => e.stopPropagation()}>
        <div className="flex items-center gap-3 border-b border-line px-5 focus-within:shadow-[inset_0_-2px_0_var(--c-accent)]">
          <Search aria-hidden className="size-5 shrink-0 text-fg-muted" />
          <input
            ref={input}
            role="combobox"
            aria-label={t("paletteTitle")}
            aria-autocomplete="list"
            aria-expanded="true"
            aria-controls="planner-palette-results"
            aria-activedescendant={items[active] ? `planner-palette-${items[active].id}` : undefined}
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
                e.preventDefault();
                choose(items[active]);
              } else if (e.key === "Escape") {
                onClose();
              } else if (e.key === "Tab") {
                e.preventDefault();
              }
            }}
            placeholder={t("palettePlaceholder")}
            className="h-14 min-w-0 flex-1 bg-transparent text-base text-fg placeholder:text-fg-subtle focus-visible:outline-none"
          />
          <kbd aria-hidden className="rounded border border-line px-1.5 py-0.5 text-xs text-fg-muted">Esc</kbd>
        </div>
        <p role="status" aria-live="polite" className="sr-only">{t("paletteResults", { count: items.length })}</p>
        <ul id="planner-palette-results" role="listbox" aria-label={t("paletteTitle")} className="max-h-96 overflow-auto p-2">
          {items.length === 0 && (
            <li role="presentation" className="px-3 py-8 text-center text-sm text-fg-muted">{t("paletteNone")}</li>
          )}
          {items.map((item, i) => {
            const heading = item.group !== lastGroup;
            lastGroup = item.group;
            return (
              <li key={item.id} role="presentation">
                {heading && <div aria-hidden className="px-3 pb-1 pt-2 text-xs font-semibold uppercase tracking-wide text-fg-subtle">{t(`paletteGroup_${item.group}`)}</div>}
                <div
                  id={`planner-palette-${item.id}`}
                  role="option"
                  aria-selected={i === active}
                  onMouseEnter={() => setActive(i)}
                  onClick={() => choose(item)}
                  className={`flex min-h-10 cursor-pointer items-center gap-3 rounded-lg border-s-2 px-3 py-1.5 text-sm ${i === active ? "border-accent bg-accent-soft text-fg" : "border-transparent text-fg hover:bg-surface-2"}`}
                >
                  <item.icon aria-hidden className="size-4 shrink-0 text-fg-muted" />
                  <span className="min-w-0 flex-1 truncate">{item.label}</span>
                  {item.hint && <span className="shrink-0 text-xs text-fg-muted">{item.hint}</span>}
                </div>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}
