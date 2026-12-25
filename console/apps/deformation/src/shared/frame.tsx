import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Link, useLocation } from "react-router";
import { Download } from "lucide-react";
import { useShell, useT } from "@kalderaio/app-sdk";
import { useNetwork } from "@kalderaio/registry";
import { usePlatformPermissions } from "@kalderaio/sdk";
import { Button, fieldClass, FigureButton, GuideButton, PageHeader, SegmentedControl, Select } from "@kalderaio/ui";
import { REFERENCE_GLOBAL, type Station } from "../api/schemas";
import { PRESETS, type Preset } from "../model/range";
import { deformationMessages } from "../messages";
import { day, isoDay } from "./format";
import { useWorkspace } from "./useWorkspace";

export const DFM_PERMISSIONS = ["deformation.solutions.read", "deformation.annotations.update", "deformation.surveys.record", "deformation.models.run", "deformation.models.prefer"] as const;
export const useDfmPermissions = () => usePlatformPermissions(DFM_PERMISSIONS);
export const useDT = () => useT(deformationMessages);

/** Every page: one question in the header, the shared toolbar, then the answer. */
export function DfmPage({ title, description, actions, toolbar, children }: { title: string; description?: string; actions?: ReactNode; toolbar?: ReactNode; children: ReactNode }) {
  const t = useDT();
  return (
    <>
      <PageHeader title={title} description={description} actions={<><VolcanoPicker />{actions}</>} />
      {toolbar && (
        <div role="group" aria-label={t("viewControls")} className="mb-[min(1.25rem,var(--d-gap-l))] flex flex-wrap items-end gap-x-[var(--d-gap)] gap-y-[var(--d-gap-s)] rounded-xl border border-line bg-surface px-[min(1rem,var(--d-pad))] py-[min(0.75rem,var(--d-pad))]">
          {toolbar}
        </div>
      )}
      {children}
    </>
  );
}

export const VIEWS = [
  { path: "", text: "navOverview" },
  { path: "gnss", text: "navGnss" },
  { path: "baselines", text: "navBaselines" },
  { path: "tilt", text: "navTilt" },
  { path: "surveys", text: "navSurveys" },
  { path: "insar", text: "navInsar" },
  { path: "model", text: "navModel" },
  { path: "events", text: "navEvents" },
] as const;

const SHARED_QUERY = ["volcano", "range", "from", "to", "ref"];

/** The app's views, one click apart, carrying the shared window and reference. */
export function ViewSwitcher() {
  const t = useDT();
  const base = useShell().app?.basePath ?? "/deformation";
  const { pathname, search } = useLocation();
  const here = pathname.replace(base, "").replace(/^\/|\/$/g, "").split("/")[0] ?? "";
  const params = new URLSearchParams(search);
  const keep = new URLSearchParams();
  for (const k of SHARED_QUERY) if (params.get(k)) keep.set(k, params.get(k)!);
  const q = keep.size ? `?${keep}` : "";
  return (
    <nav aria-label={t("views")} className="-mx-1 min-w-0 overflow-x-auto px-1">
      <ul className="flex w-max items-center gap-0.5 rounded-lg bg-surface-2 p-0.5">
        {VIEWS.map((v) => {
          const on = here === v.path;
          return (
            <li key={v.path}>
              <Link
                to={`${base}${v.path ? `/${v.path}` : ""}${q}`}
                aria-current={on ? "page" : undefined}
                className={`block whitespace-nowrap rounded-md px-2.5 py-1 text-sm focus-visible:outline-2 focus-visible:outline-accent ${on ? "bg-surface font-semibold text-fg shadow-card" : "text-fg-muted hover:text-fg"}`}
              >
                {t(v.text)}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

/**
 * A full-viewport analysis view: a compact bar with the title, the views and the actions, the controls under it, and
 * the body taking the rest of the height on large screens (stacked and scrolling on small ones).
 */
export function DfmWorkspace({ title, actions, toolbar, busy, children }: { title: string; actions?: ReactNode; toolbar?: ReactNode; busy?: boolean; children: ReactNode }) {
  const t = useDT();
  const body = useRef<HTMLDivElement>(null);
  return (
    <div className="flex flex-col gap-[var(--d-gap-s)] lg:h-[calc(100dvh-3rem)] lg:gap-0">
      <header className="flex flex-wrap items-center gap-x-[var(--d-gap)] gap-y-2 lg:border-b lg:border-line lg:bg-surface lg:px-[min(1rem,var(--d-pad))] lg:py-2">
        <h1 className="text-lg font-semibold text-fg">{title}</h1>
        <VolcanoPicker />
        <ViewSwitcher />
        <div className="ms-auto flex flex-wrap items-center gap-2">
          {actions}
          <FigureButton target={body} title={title} />
          <GuideButton />
        </div>
      </header>
      {toolbar && (
        <div role="group" aria-label={t("viewControls")} className="flex flex-wrap items-end gap-x-[var(--d-gap)] gap-y-[var(--d-gap-s)] rounded-xl border border-line bg-surface px-[min(1rem,var(--d-pad))] py-[min(0.75rem,var(--d-pad))] lg:rounded-none lg:border-x-0 lg:border-t-0 lg:py-2">
          {toolbar}
        </div>
      )}
      <div ref={body} className="relative min-h-0 lg:flex-1">
        {busy && (
          <div role="progressbar" aria-label={t("loading")} className="absolute inset-x-0 top-0 z-10 h-0.5 overflow-hidden bg-accent-soft">
            <div className="h-full w-1/3 animate-pulse bg-accent" />
          </div>
        )}
        {children}
      </div>
    </div>
  );
}

/** Which volcano every view shows; hidden when the service has one network. */
export function VolcanoPicker() {
  const t = useDT();
  const ws = useWorkspace();
  const net = useNetwork();
  if (ws.volcanoes.length < 2) return null;
  const name = (id: string) => net.data?.volcanoes.find((v) => v.id === id)?.display_name || id;
  return (
    <Select
      aria-label={t("volcano")}
      width="auto"
      value={ws.volcano}
      onChange={(e) => ws.setVolcano(e.target.value)}
      options={ws.volcanoes.map((id) => ({ value: id, label: name(id) }))}
    />
  );
}

const PRESET_KEY: Record<Preset, "range30d" | "range90d" | "range180d" | "range1y" | "range2y" | "range3y"> = { "30d": "range30d", "90d": "range90d", "180d": "range180d", "1y": "range1y", "2y": "range2y", "3y": "range3y" };

/** The shared window: presets ending now, or two days. Zooming a chart sets the days. */
export function RangeControl() {
  const t = useDT();
  const id = useId();
  const ws = useWorkspace();
  const { range } = ws;
  const [custom, setCustom] = useState(range.preset === null);
  const from = isoDay(range.from);
  const to = isoDay(Date.parse(range.to) - 1);
  const apply = (f: string, tt: string) => {
    const a = Date.parse(`${f}T00:00:00Z`);
    const b = Date.parse(`${tt}T00:00:00Z`) + 86_400_000;
    if (Number.isFinite(a) && Number.isFinite(b) && b - a >= 7 * 86_400_000) ws.setSpan(a, b);
  };
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <span id={id} className="text-xs font-medium text-fg">{t("window")}</span>
      <div className="flex flex-wrap items-center gap-2">
        <SegmentedControl
          labelledBy={id}
          value={custom || range.preset === null ? "custom" : range.preset}
          onChange={(v) => {
            if (v === "custom") return setCustom(true);
            setCustom(false);
            ws.setPreset(v);
          }}
          options={[...PRESETS.map((p) => ({ value: p, label: t(PRESET_KEY[p]) })), { value: "custom" as const, label: t("rangeCustom") }]}
        />
        {custom || range.preset === null ? (
          <span className="inline-flex flex-wrap items-center gap-1.5 text-sm">
            <input type="date" aria-label={t("rangeFrom")} value={from} max={to} onChange={(e) => apply(e.target.value, to)} className={`${fieldClass} w-auto`} />
            <span aria-hidden>–</span>
            <input type="date" aria-label={t("rangeTo")} value={to} min={from} max={isoDay(Date.now())} onChange={(e) => apply(from, e.target.value)} className={`${fieldClass} w-auto`} />
          </span>
        ) : (
          <span className="text-sm tabular-nums text-fg-muted">{t("rangeSpan", { from: day(range.from), to: day(Date.parse(range.to) - 1) })}</span>
        )}
      </div>
    </div>
  );
}

/** Positions relative to a fixed station (plate motion and common noise removed) or in the global frame. */
export function ReferenceControl({ stations }: { stations: Station[] }) {
  const t = useDT();
  const ws = useWorkspace();
  const options = [
    ...stations.filter((s) => s.role === "reference").map((s) => ({ value: s.code, label: t("refFixed", { station: s.code }) })),
    ...stations.filter((s) => s.role !== "reference").map((s) => ({ value: s.code, label: t("refFixed", { station: s.code }) })),
    { value: REFERENCE_GLOBAL, label: t("refGlobal") },
  ];
  return (
    <label className="flex min-w-0 flex-col gap-1.5">
      <span className="text-xs font-medium text-fg">{t("reference")}</span>
      <Select width="auto" options={options} value={ws.reference} onChange={(e) => ws.setReference(e.target.value)} />
    </label>
  );
}

/** Station toggles for comparing: at most `max` on at once, each in its fixed colour. */
export function StationToggles({ label, stations, selected, onChange, max, colorOf }: { label: string; stations: string[]; selected: string[]; onChange: (s: string[]) => void; max: number; colorOf?: (s: string) => string | undefined }) {
  const t = useDT();
  const id = useId();
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <span id={id} className="text-xs font-medium text-fg">{label}</span>
      <div role="group" aria-labelledby={id} className="flex flex-wrap gap-1.5">
        {stations.map((s) => {
          const on = selected.includes(s);
          const full = !on && selected.length >= max;
          const color = colorOf?.(s);
          return (
            <button
              key={s}
              type="button"
              aria-pressed={on}
              aria-disabled={full || undefined}
              title={full ? t("compareMax", { count: max }) : undefined}
              onClick={() => {
                if (full) return;
                onChange(on ? (selected.length > 1 ? selected.filter((x) => x !== s) : selected) : [...selected, s]);
              }}
              className={`inline-flex h-8 items-center gap-1.5 rounded-full border px-[min(0.75rem,var(--d-pad))] text-sm focus-visible:outline-2 focus-visible:outline-accent ${on ? "border-accent bg-accent-soft font-semibold text-fg" : "border-line text-fg-muted hover:bg-surface-2"} ${full ? "opacity-50" : ""}`}
            >
              {on && color && <span aria-hidden className="inline-block size-2.5 rounded-full" style={{ background: color }} />}
              {s}
            </button>
          );
        })}
      </div>
    </div>
  );
}

export type ExportItem = { label: string; run: () => void; disabled?: boolean };

/** One button for every way to take the page's content away: data as CSV, the figure as SVG or PNG. */
export function ExportMenu({ items }: { items: ExportItem[] }) {
  const t = useDT();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const menuId = useId();
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !box.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", close);
    box.current?.querySelector<HTMLButtonElement>("[role=menuitem]")?.focus();
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", close);
    };
  }, [open]);
  return (
    <div ref={box} className="relative">
      <Button size="sm" variant="secondary" aria-haspopup="menu" aria-expanded={open} aria-controls={open ? menuId : undefined} onClick={() => setOpen((v) => !v)}>
        <Download aria-hidden className="size-4" />
        {t("export")}
      </Button>
      {open && (
        <div id={menuId} role="menu" aria-label={t("export")} className="absolute end-0 top-9 z-20 min-w-48 rounded-lg border border-line bg-surface p-1 shadow-card">
          {items.map((it) => (
            <button
              key={it.label}
              type="button"
              role="menuitem"
              disabled={it.disabled}
              onClick={() => {
                setOpen(false);
                it.run();
              }}
              onKeyDown={(e) => {
                if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
                e.preventDefault();
                const all = [...(box.current?.querySelectorAll<HTMLButtonElement>("[role=menuitem]") ?? [])];
                const i = all.indexOf(e.currentTarget);
                all[(i + (e.key === "ArrowDown" ? 1 : all.length - 1)) % all.length]?.focus();
              }}
              className="block w-full rounded-md px-[min(0.75rem,var(--d-pad))] py-1.5 text-start text-sm text-fg hover:bg-surface-2 focus:bg-surface-2 focus:outline-none disabled:opacity-50"
            >
              {it.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** A labelled switch-like choice between a few options, as pressed buttons. */
export function Segmented<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: { id: T; label: string }[]; onChange: (v: T) => void }) {
  const id = useId();
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <span id={id} className="text-xs font-medium text-fg">{label}</span>
      <SegmentedControl labelledBy={id} value={value} onChange={onChange} options={options.map((o) => ({ value: o.id, label: o.label }))} />
    </div>
  );
}
