import { useEffect, useRef, useState, type ReactNode } from "react";
import { useSearchParams } from "react-router";
import { Lock } from "lucide-react";
import { formatDateTime, formatNumber, useT } from "@kalderaio/app-sdk";
import { usePlatformPermissions } from "@kalderaio/sdk";
import { EmptyState, ErrorState, FigureButton, Loading, PageHeader, Select } from "@kalderaio/ui";
import { useVolcanoes } from "../api/client";
import type { Volcano } from "../api/schemas";
import { similarityMessages } from "../messages";

export const useST = () => useT(similarityMessages);
export type ST = ReturnType<typeof useST>;

export const READ = "similarity.families.read";
export const LABEL = "similarity.families.update";
export const TEMPLATES = "similarity.templates.update";
export const RETRACT = "similarity.detections.retract";
export const useSimPermissions = () => usePlatformPermissions([READ, LABEL, TEMPLATES, RETRACT]);

/** The volcano in the address, else the first with similarity on, else the first. */
export function useVolcano(): { volcano: Volcano | null; all: Volcano[]; set: (id: string) => void; pending: boolean; error: unknown } {
  const q = useVolcanoes();
  const [params, setParams] = useSearchParams();
  const all = q.data ?? [];
  const want = params.get("volcano");
  const volcano = all.find((v) => v.id === want) ?? all.find((v) => v.enabled) ?? all[0] ?? null;
  const set = (id: string) => {
    const p = new URLSearchParams(params);
    p.set("volcano", id);
    setParams(p, { replace: true });
  };
  return { volcano, all, set, pending: q.isPending, error: q.error };
}

/** Every page: the question in the header and the answer below, for people who may read families. */
export function SimPage({ title, description, actions, children, wide = true }: { title: string; description?: string; actions?: ReactNode; children: ReactNode; wide?: boolean }) {
  const t = useST();
  const perms = useSimPermissions();
  const { volcano, pending, error } = useVolcano();
  const allowed = perms.can(READ);
  const body = !allowed ? (
    perms.pending ? <Loading label={t("loading")} /> : <EmptyState icon={Lock} title={t("noAccessTitle")} description={t("noAccessBody")} headingLevel={2} />
  ) : error ? (
    <ErrorState error={error} />
  ) : !volcano ? (
    pending ? <Loading label={t("loading")} /> : <EmptyState title={t("noVolcano")} description={t("noVolcanoBody")} headingLevel={2} />
  ) : (
    children
  );
  return (
    <div className={wide ? undefined : "max-w-5xl"}>
      <PageHeader
        title={title}
        description={allowed ? description : undefined}
        actions={
          allowed ? (
            <div className="flex flex-wrap items-center gap-2">
              <VolcanoPicker />
              {actions}
            </div>
          ) : undefined
        }
      />
      {body}
    </div>
  );
}

function VolcanoPicker() {
  const t = useST();
  const { volcano, all, set } = useVolcano();
  if (all.length < 2 || !volcano) return null;
  return <Select aria-label={t("volcano")} width="auto" value={volcano.id} onChange={(e) => set(e.target.value)} options={all.map((v) => ({ value: v.id, label: v.display_name }))} />;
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

export const num = (v: number | null | undefined, digits = 0) => (v === null || v === undefined || !Number.isFinite(v) ? "—" : formatNumber(Number(v.toFixed(digits)), { maximumFractionDigits: digits }));
export const when = (iso: string | null | undefined) => (iso ? formatDateTime(iso, { dateStyle: "medium", timeStyle: "medium", timeZone: "UTC" }) : "—");
export const short = (iso: string) => formatDateTime(iso, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "UTC" });

/** A family's display name: its label, else its id. */
export const familyName = (f: { label: string; id: string }) => f.label || f.id;

/** Round axis steps of a time range in seconds since the epoch: about n per axis. */
export function timeTicks(t0: number, t1: number, n = 6): number[] {
  const span = t1 - t0;
  const steps = [60, 300, 600, 1800, 3600, 3 * 3600, 6 * 3600, 12 * 3600, 86400, 2 * 86400, 7 * 86400, 14 * 86400, 30 * 86400];
  const step = steps.find((s) => span / s <= n) ?? steps.at(-1)!;
  const out: number[] = [];
  for (let v = Math.ceil(t0 / step) * step; v <= t1; v += step) out.push(v);
  return out;
}

export function tickLabel(t: number, span: number): string {
  const d = new Date(t * 1000);
  return span > 3 * 86400
    ? formatDateTime(d, { month: "short", day: "numeric", timeZone: "UTC" })
    : span > 86400
      ? formatDateTime(d, { day: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "UTC" })
      : formatDateTime(d, { hour: "2-digit", minute: "2-digit", timeZone: "UTC" });
}

/** Detections that are neither a member nor another detection of the same event (within 2 s), as the service
 * counts them. */
export function newDetections<D extends { time: string }>(memberTimes: string[], dets: D[]): D[] {
  const seen = memberTimes.map((t) => Date.parse(t));
  const out: D[] = [];
  for (const d of [...dets].sort((a, b) => a.time.localeCompare(b.time))) {
    const t = Date.parse(d.time);
    if (seen.some((s) => Math.abs(s - t) <= 2000)) continue;
    seen.push(t);
    out.push(d);
  }
  return out;
}

export const FAMILY_COLORS = ["var(--c-accent)", "var(--c-teal)", "var(--c-warn)", "var(--c-info)", "var(--c-bad)", "var(--c-ok)"];
export const familyColor = (i: number) => FAMILY_COLORS[i % FAMILY_COLORS.length]!;
