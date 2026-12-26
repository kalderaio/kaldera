import { useEffect, useRef, useState, type ReactNode } from "react";
import { Lock, ShieldAlert } from "lucide-react";
import { formatDateTime, formatInZone, formatNumber, useT, zoneTicks } from "@openkaldera/app-sdk";
import { useChosenVolcano, VolcanoMissing } from "@openkaldera/registry";
import { usePlatformPermissions } from "@openkaldera/sdk";
import { EmptyState, ErrorState, FigureButton, Loading, PageHeader, Workspace, type WorkspacePane } from "@openkaldera/ui";
import { useEventVolcanoes, useVolcanoes } from "../api/client";
import type { Place, Volcano } from "../api/schemas";
import { forecastMessages } from "../messages";

export const useFT = () => useT(forecastMessages);
export type FT = ReturnType<typeof useFT>;

export const READ = "forecast.data.read";
export const FITS = "forecast.fits.update";
export const NOISE = "forecast.settings.update";
export const RULES_READ = "alarms.alarms.read";
export const RULES_WRITE = "alarms.settings.update";
export const useFcPermissions = () => usePlatformPermissions([READ, FITS, NOISE, RULES_READ, RULES_WRITE]);

type Chosen<T> = { volcano: T | null; missing: string | null; pending: boolean; error: unknown };

/** The volcano in the address, else the first. */
export const useVolcano = (): Chosen<Volcano> => useChosen(useVolcanoes());

/** The Rules page's volcano, from the events catalogue's volcanoes. */
export const useRulesVolcano = (): Chosen<Place> => usePlaces(true);

function usePlaces(rules: boolean): Chosen<Place> {
  const fc = useVolcanoes(!rules);
  const ev = useEventVolcanoes(rules);
  return useChosen<Place>(rules ? ev : fc);
}

function useChosen<T extends Place>(q: { data?: T[]; isPending: boolean; error: unknown }): Chosen<T> {
  return { ...useChosenVolcano(q.data), pending: q.isPending, error: q.error };
}

/** The page's volcano for people who may read forecasts (rules: alarm criteria), else why there is nothing to show. */
function useGate(rules: boolean): { allowed: boolean; instead: ReactNode } {
  const t = useFT();
  const perms = useFcPermissions();
  const { volcano, missing, pending, error } = usePlaces(rules);
  const allowed = perms.can(rules ? RULES_READ : READ);
  const instead = !allowed ? (
    perms.pending ? <Loading label={t("loading")} /> : <EmptyState icon={Lock} title={t("noAccessTitle")} description={t("noAccessBody")} headingLevel={2} />
  ) : error ? (
    <ErrorState error={error} />
  ) : missing ? (
    <VolcanoMissing volcano={missing} app={t("appName")} />
  ) : !volcano ? (
    pending ? <Loading label={t("loading")} /> : <EmptyState title={t("noVolcano")} description={t("noVolcanoBody")} headingLevel={2} />
  ) : null;
  return { allowed, instead };
}

/** Every scrolling page: the question in the header and the answer below. */
export function FcPage({ title, description, actions, children, rules = false }: { title: string; description?: string; actions?: ReactNode; children: ReactNode; rules?: boolean }) {
  const { allowed, instead } = useGate(rules);
  return (
    <div className="min-w-0">
      <PageHeader
        title={title}
        description={allowed ? description : undefined}
        actions={allowed ? actions : undefined}
      />
      {instead ?? children}
    </div>
  );
}

/** A full-height analysis page: the settings beside the plot, tables under it. */
export function FcWorkspace({ title, actions, side, bottom, children }: { title: string; actions?: ReactNode; side?: WorkspacePane; bottom?: WorkspacePane; children: ReactNode }) {
  const { instead } = useGate(false);
  if (instead) return <Workspace title={title}>{instead}</Workspace>;
  return (
    <Workspace title={title} actions={actions} side={side} bottom={bottom}>
      {children}
    </Workspace>
  );
}

/** The notice every forecast carries: a trend of one precursor, not a prediction to act on alone. */
export function DecisionNotice({ text }: { text?: string }) {
  const t = useFT();
  return (
    <div role="note" className="flex items-start gap-2 rounded-lg border border-warn/40 bg-warn-soft px-[min(0.75rem,var(--d-pad))] py-2 text-sm text-fg">
      <ShieldAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-warn" />
      <p>
        <strong className="font-semibold">{t("decisionSupport")}</strong> {text ?? t("decisionBody")}
      </p>
    </div>
  );
}

export function Panel({ title, actions, children, id, className }: { title: string; actions?: ReactNode; children: ReactNode; id: string; className?: string }) {
  return (
    <section aria-labelledby={id} className={`min-w-0 rounded-xl border border-line bg-surface p-[min(0.75rem,var(--d-pad))] shadow-card ${className ?? ""}`}>
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
        <h2 id={id} className="type-heading text-fg">
          {title}
        </h2>
        <div data-figure-actions className="flex flex-wrap items-center gap-2 empty:hidden">
          {actions}
          <FigureButton title={title} />
        </div>
      </div>
      {children}
    </section>
  );
}

export function useWidth<T extends HTMLElement>(fallback = 720) {
  const ref = useRef<T>(null);
  const [w, setW] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (typeof ResizeObserver === "undefined") {
      setW(fallback);
      return;
    }
    const ro = new ResizeObserver((e) => setW(Math.floor(e[0]?.contentRect.width ?? 0)));
    ro.observe(el);
    return () => ro.disconnect();
  }, [fallback]);
  return [ref, w || fallback] as const;
}

export const num = (v: number | null | undefined, digits = 0) => {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  const r = Number(v.toFixed(digits));
  return formatNumber(r === 0 ? 0 : r, { maximumFractionDigits: digits });
};
export const when = (iso: string | null | undefined) => (iso ? formatDateTime(iso, { dateStyle: "medium", timeStyle: "short" }) : "—");
const SHORT = { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" } as const;
export const short = (iso: string | null | undefined) => (iso ? formatDateTime(iso, SHORT) : "—");
/** The same, naming the zone. */
export const shortInZone = (iso: string | null | undefined) => (iso ? formatInZone(iso, SHORT) : "—");
/** A UTC day, which dv/v is computed for. */
export const dayText = (iso: string | null | undefined) => (iso ? formatDateTime(iso.length === 10 ? `${iso}T00:00:00Z` : iso, { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }) : "—");
export const sec = (iso: string) => Date.parse(iso) / 1000;

/** Hours as "36 h" or "2.5 d". */
export function hoursText(t: FT, h: number | null | undefined): string {
  if (h === null || h === undefined || !Number.isFinite(h)) return "—";
  return Math.abs(h) >= 72 ? t("daysN", { n: num(h / 24, 1) }) : t("hoursN", { n: num(h, h < 10 ? 1 : 0) });
}

/** Round axis steps of a time range in seconds since the epoch: about n per axis. */
export function timeTicks(t0: number, t1: number, n = 6, zone?: string): number[] {
  const span = t1 - t0;
  const steps = [3600, 3 * 3600, 6 * 3600, 12 * 3600, 86400, 2 * 86400, 7 * 86400, 14 * 86400, 30 * 86400, 91 * 86400];
  const step = steps.find((s) => span / s <= n) ?? steps.at(-1)!;
  return zoneTicks(t0 * 1000, t1 * 1000, step * 1000, zone).map((t) => t / 1000);
}

export function tickLabel(t: number, span: number, timeZone?: string): string {
  const d = new Date(t * 1000);
  return span > 3 * 86400
    ? formatDateTime(d, { month: "short", day: "numeric", timeZone })
    : formatDateTime(d, { day: "numeric", hour: "2-digit", minute: "2-digit", timeZone });
}

/** Round axis steps: 1, 2 or 5 × 10ⁿ, about n per axis. */
export function niceTicks(lo: number, hi: number, n = 3): number[] {
  if (!(hi > lo)) return [lo];
  const raw = (hi - lo) / n;
  const p = Math.pow(10, Math.floor(Math.log10(raw)));
  const step = (raw / p < 1.5 ? 1 : raw / p < 3.5 ? 2 : raw / p < 7.5 ? 5 : 10) * p;
  const out: number[] = [];
  for (let v = Math.floor(lo / step + 1e-6) * step; v < hi + step - step * 1e-6; v += step) out.push(Math.round(v * 1e6) / 1e6);
  return out;
}

export const digitsFor = (ticks: number[]) => {
  const step = ticks.length > 1 ? ticks[1]! - ticks[0]! : 1;
  return Math.max(0, Math.min(4, Math.ceil(-Math.log10(step) - 1e-9)));
};

/** An ISO time as the value of a datetime-local input, in UTC. */
export const toLocalInput = (iso: string | null | undefined) => (iso ? new Date(iso).toISOString().slice(0, 16) : "");
export const fromLocalInput = (v: string) => (v ? new Date(`${v}:00Z`).toISOString() : "");
export const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export const SERIES_COLORS = ["var(--c-accent)", "var(--c-teal)", "var(--c-warn)", "var(--c-info)", "var(--c-bad)", "var(--c-ok)"];
export const seriesColor = (i: number) => SERIES_COLORS[i % SERIES_COLORS.length]!;
