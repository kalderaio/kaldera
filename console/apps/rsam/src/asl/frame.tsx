import type { ReactNode } from "react";
import { Link, useSearchParams } from "react-router";
import { Lock } from "lucide-react";
import { formatDateTime, formatNumber } from "@kalderaio/app-sdk";
import { usePlatformPermissions } from "@kalderaio/sdk";
import { EmptyState, ErrorState, FigureButton, Loading, PageHeader, Select } from "@kalderaio/ui";
import { CALIBRATE, READ, SETTINGS_UPDATE, useVolcanoes, type Volcano } from "./api";
import { useAT } from "./messages";

export const useAslPermissions = () => usePlatformPermissions([READ, CALIBRATE, SETTINGS_UPDATE]);

/** The volcano in the address, else the first with ASL or DR on, else the first. */
export function useVolcano(): { volcano: Volcano | null; all: Volcano[]; set: (id: string) => void; pending: boolean; error: unknown } {
  const q = useVolcanoes();
  const [params, setParams] = useSearchParams();
  const all = q.data ?? [];
  const volcano = all.find((v) => v.id === params.get("volcano")) ?? all.find((v) => v.active) ?? all[0] ?? null;
  const set = (id: string) => {
    const p = new URLSearchParams(params);
    p.set("volcano", id);
    setParams(p, { replace: true });
  };
  return { volcano, all, set, pending: q.isPending, error: q.error };
}

/** Every source page: the permission gate, the volcano picker, and the volcano's settings when it is off. */
export function AslPage({ title, description, actions, children }: { title: string; description: string; actions?: ReactNode; children: (v: Volcano) => ReactNode }) {
  const t = useAT();
  const perms = useAslPermissions();
  const { volcano, all, set, pending, error } = useVolcano();
  const allowed = perms.can(READ);
  const body = !allowed ? (
    perms.pending ? <Loading label={t("loading")} /> : <EmptyState icon={Lock} title={t("noAccessTitle")} description={t("noAccessBody")} headingLevel={2} />
  ) : error ? (
    <ErrorState error={error} />
  ) : !volcano ? (
    pending ? <Loading label={t("loading")} /> : <EmptyState title={t("noVolcano")} description={t("noVolcanoBody")} headingLevel={2} />
  ) : !volcano.active ? (
    <EmptyState
      title={t("offTitle")}
      description={t("offBody", { volcano: volcano.display_name })}
      headingLevel={2}
      action={
        <Link to="/settings/volcanoes" className="text-link hover:underline">
          {t("openSettings")}
        </Link>
      }
    />
  ) : (
    children(volcano)
  );
  return (
    <>
      <PageHeader
        title={title}
        description={allowed ? description : undefined}
        actions={
          allowed ? (
            <div className="flex flex-wrap items-center gap-2">
              {all.length > 1 && volcano && <Select aria-label={t("volcano")} width="auto" value={volcano.id} onChange={(e) => set(e.target.value)} options={all.map((v) => ({ value: v.id, label: v.display_name }))} />}
              {actions}
            </div>
          ) : undefined
        }
      />
      {body}
    </>
  );
}

export function Tile({ label, value, detail, tone }: { label: string; value: ReactNode; detail?: ReactNode; tone?: "bad" | "warn" }) {
  return (
    <div className={`min-w-0 rounded-xl border bg-surface px-[min(0.75rem,var(--d-pad))] py-2 shadow-card ${tone === "bad" ? "border-bad" : tone === "warn" ? "border-warn" : "border-line"}`}>
      <div className="text-xs text-fg-muted">{label}</div>
      <div className="type-heading truncate text-fg">{value}</div>
      {detail && <div className="text-xs text-fg-muted">{detail}</div>}
    </div>
  );
}

export function Panel({ id, title, actions, children, className }: { id: string; title: string; actions?: ReactNode; children: ReactNode; className?: string }) {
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

export const num = (v: number | null | undefined, digits = 0) => (v === null || v === undefined || !Number.isFinite(v) ? "—" : formatNumber(Number(v.toFixed(digits)), { maximumFractionDigits: digits, minimumFractionDigits: digits }));
export const when = (iso: string | null | undefined) => (iso ? formatDateTime(iso, { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" }) : "—");
export const clock = (sec: number) => formatDateTime(new Date(sec * 1000).toISOString(), { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: "UTC" });
