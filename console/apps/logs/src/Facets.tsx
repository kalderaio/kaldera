import { useId, useState, type MouseEvent, type ReactNode } from "react";
import { clsx } from "clsx";
import { Check, ChevronDown, Minus } from "lucide-react";
import { formatNumber } from "@openkaldera/app-sdk";
import { LOG_LEVELS, type LogLevel } from "@openkaldera/sdk";
import { Input } from "@openkaldera/ui";
import { excludeLevel, facetRows, includeLevel, levelState, toggleFacet, type FacetKind, type FacetState } from "./analysis";
import { SeriesGlyph } from "./glyphs";
import type { LevelCounts, View } from "./model";
import { levelLabel, useLogsT } from "./text";

const SHOWN = 12;

type Row = { key: string; label: string; count: number | null; state: FacetState; glyph?: ReactNode; mono?: boolean };

function FacetGroup({ title, rows, max, onPick, filterable }: { title: string; rows: Row[]; max: number; onPick: (key: string, exclude: boolean) => void; filterable?: boolean }) {
  const t = useLogsT();
  const [open, setOpen] = useState(true);
  const [all, setAll] = useState(false);
  const [find, setFind] = useState("");
  const shown = rows.filter((r) => !find || r.label.toLowerCase().includes(find.toLowerCase()));
  const visible = all || find ? shown : shown.slice(0, SHOWN).concat(shown.slice(SHOWN).filter((r) => r.state));
  const id = useId();
  return (
    <section aria-labelledby={id} className="border-b border-line py-2">
      <h3 id={id}>
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="flex w-full items-center justify-between px-[min(0.75rem,var(--d-pad))] py-1 text-xs font-semibold uppercase tracking-wide text-fg-muted hover:text-fg"
        >
          {title}
          <ChevronDown aria-hidden className={clsx("size-4 transition-transform", !open && "-rotate-90")} />
        </button>
      </h3>
      {open && (
        <>
          {filterable && rows.length > SHOWN && (
            <div className="px-[min(0.75rem,var(--d-pad))] pb-1 pt-0.5">
              <Input aria-label={t("facetFind", { name: title })} placeholder={t("facetFindPlaceholder")} value={find} onChange={(e) => setFind(e.target.value)} className="h-7 text-xs" />
            </div>
          )}
          <ul className="flex flex-col">
            {visible.map((r) => (
              <li key={r.key} className="group relative flex items-center">
                <button
                  type="button"
                  aria-pressed={r.state === "in"}
                  title={t("facetHint")}
                  onClick={(e: MouseEvent) => onPick(r.key, e.ctrlKey || e.metaKey)}
                  className={clsx(
                    "relative flex min-w-0 flex-1 items-center gap-2 py-1 pe-8 ps-3 text-start text-xs hover:bg-surface-2",
                    r.state === "in" && "bg-accent-soft",
                    r.state === "out" && "text-fg-subtle line-through",
                  )}
                >
                  {r.count !== null && max > 0 && (
                    <span aria-hidden className="absolute bottom-0 start-3 h-0.5 rounded-full bg-accent/45" style={{ width: `calc((100% - 2.75rem) * ${r.count / max})` }} />
                  )}
                  <span aria-hidden className={clsx("relative flex size-3.5 shrink-0 items-center justify-center rounded-sm border", r.state === "in" ? "border-accent bg-accent text-accent-fg" : r.state === "out" ? "border-bad bg-bad text-bad-fg" : "border-control")}>
                    {r.state === "in" && <Check className="size-3" />}
                    {r.state === "out" && <Minus className="size-3" />}
                  </span>
                  {r.glyph && <span className="relative">{r.glyph}</span>}
                  <span className={clsx("relative min-w-0 flex-1 truncate", r.mono && "font-mono")}>{r.label}</span>
                  {r.state === "out" && <span className="sr-only">{t("facetExcluded")}</span>}
                  {r.count !== null && <span className="relative tabular-nums text-fg-muted">{formatNumber(r.count)}</span>}
                </button>
                <button
                  type="button"
                  aria-label={t(r.state === "out" ? "facetInclude" : "facetExclude", { value: r.label })}
                  title={t(r.state === "out" ? "facetInclude" : "facetExclude", { value: r.label })}
                  onClick={() => onPick(r.key, true)}
                  className="absolute end-1 flex size-6 items-center justify-center rounded text-fg-muted opacity-0 hover:bg-surface hover:text-fg focus-visible:opacity-100 group-hover:opacity-100"
                >
                  <Minus aria-hidden className="size-3.5" />
                </button>
              </li>
            ))}
            {rows.length === 0 && <li className="px-[min(0.75rem,var(--d-pad))] py-1 text-xs text-fg-muted">{t("facetEmpty")}</li>}
          </ul>
          {!find && shown.length > SHOWN && (
            <button type="button" onClick={() => setAll(!all)} className="px-[min(0.75rem,var(--d-pad))] py-1 text-xs text-link hover:underline">
              {all ? t("facetFewer") : t("facetMore", { count: shown.length - SHOWN })}
            </button>
          )}
        </>
      )}
    </section>
  );
}

export function Facets({
  view,
  set,
  levelCounts,
  services,
  stations,
}: {
  view: View;
  set: (patch: Partial<View>) => void;
  levelCounts: LevelCounts | null;
  services: { totals: Map<string, number> | null; known: string[] };
  /** Omitted on a station's own page. */
  stations?: { totals: Map<string, number> | null; known: string[] };
}) {
  const t = useLogsT();
  const levelRows: Row[] = LOG_LEVELS.map((l) => ({
    key: l,
    label: levelLabel(t, l),
    count: levelCounts ? levelCounts[l] : null,
    state: levelState(view.levels, l),
    glyph: <SeriesGlyph by="level" k={l} size={10} />,
  }));
  const named = (kind: FacetKind, f: { totals: Map<string, number> | null; known: string[] }): Row[] =>
    facetRows(f.totals, f.known, view, kind).map((r) => ({ ...r, label: r.key, mono: true }));
  const maxOf = (rows: Row[]) => Math.max(0, ...rows.map((r) => r.count ?? 0));
  const serviceRows = named("service", services);
  const stationRows = stations ? named("station", stations) : [];
  return (
    <div className="flex flex-col">
      <p className="px-[min(0.75rem,var(--d-pad))] pb-0.5 pt-2 text-xs leading-4 text-fg-subtle">{t("facetHint")}</p>
      <FacetGroup
        title={t("levels")}
        rows={levelRows}
        max={maxOf(levelRows)}
        onPick={(k, exclude) => set({ levels: exclude ? excludeLevel(view.levels, k as LogLevel) : includeLevel(view.levels, k as LogLevel) })}
      />
      <FacetGroup title={t("services")} rows={serviceRows} max={maxOf(serviceRows)} filterable onPick={(k, exclude) => set(toggleFacet(view, "service", k, exclude))} />
      {stations && <FacetGroup title={t("stations")} rows={stationRows} max={maxOf(stationRows)} filterable onPick={(k, exclude) => set(toggleFacet(view, "station", k, exclude))} />}
    </div>
  );
}
