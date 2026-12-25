import type { ReactNode } from "react";
import type { Store } from "@openkaldera/sdk";
import { StatusBadge, StatusGlyph, type Freshness } from "@openkaldera/ui";
import { ByteBars } from "./ByteBars";
import { daysUntilFull, storeState } from "./model";
import { useStorageText } from "./text";

/** A store at a glance: size, growth, disk room and the last 30 days. The whole tile opens its details. */
export function StoreTile({ s, active, onOpen }: { s: Store; active: boolean; onOpen: () => void }) {
  const x = useStorageText();
  const { t } = x;
  const st = storeState(s);
  const left = daysUntilFull(s);
  const measured = s.configured && !s.error;
  return (
    <TileFrame
      status={st.status}
      title={x.name(s.id)}
      subtitle={x.holds(s.id)}
      active={active}
      onOpen={measured ? onOpen : undefined}
      openLabel={t("select", { store: x.name(s.id) })}
      badge={st.status !== "ok" ? <StatusBadge status={st.status}>{!s.configured ? t("notMeasured") : s.error ? t("measureFailed") : x.state(st.status)}</StatusBadge> : undefined}
    >
      {measured ? (
        <>
          <div className="flex flex-wrap items-baseline justify-between gap-x-3">
            <span className="type-figure text-2xl text-fg">{x.bytes(s.bytes)}</span>
            <span className="text-sm font-medium tabular-nums text-fg-muted">
              {s.growth_per_day !== null ? t("perDay", { bytes: x.bytes(s.growth_per_day) }) : s.id === "postgres" ? t("noGrowth") : t("growthUnknown")}
            </span>
          </div>
          <p className="text-xs text-fg-muted">{x.items(s)}</p>
          {s.disk ? (
            <div className="mt-1">
              <DiskBar used={s.disk.total - s.disk.free} total={s.disk.total} status={st.status} />
              <p className="mt-1 text-xs text-fg-muted">
                {t("diskUsed", { used: x.bytes(s.disk.total - s.disk.free), total: x.bytes(s.disk.total) })}
                {left !== null && ` · ${t("daysLeft", { days: x.days(left) })}`}
              </p>
            </div>
          ) : (
            <p className="mt-1 text-xs text-fg-subtle">{t("diskUnknown")}</p>
          )}
          {s.by_day.length > 0 && s.growth_per_day !== null && (
            <div className="mt-auto pt-2">
              <ByteBars label={t("addedTitle")} days={s.by_day} height={36} compact tone={st.status === "stopped" ? "bad" : st.status === "late" ? "warn" : "accent"} />
            </div>
          )}
        </>
      ) : (
        <p className="text-sm text-fg-muted">{s.error ? t("errorDetail", { error: s.error }) : t("helpNotMeasuredBody")}</p>
      )}
    </TileFrame>
  );
}

/** The used share of a disk; the bar is coloured by the store's state. */
function DiskBar({ used, total, status }: { used: number; total: number; status: Freshness }) {
  const x = useStorageText();
  const pct = total > 0 ? Math.min(100, (100 * used) / total) : 0;
  const fill = status === "stopped" ? "bg-bad" : status === "late" ? "bg-warn" : "bg-accent";
  return (
    <div role="img" aria-label={x.t("diskUsed", { used: x.bytes(used), total: x.bytes(total) })} className="h-2 w-full overflow-hidden rounded-full bg-surface-2">
      <div className={`h-full rounded-full ${fill}`} style={{ width: `${pct}%` }} />
    </div>
  );
}

export function TileFrame({
  status,
  title,
  subtitle,
  badge,
  active,
  onOpen,
  openLabel,
  children,
}: {
  status: Freshness;
  title: string;
  subtitle: string;
  badge?: ReactNode;
  active?: boolean;
  onOpen?: () => void;
  openLabel?: string;
  children: ReactNode;
}) {
  const cls = `flex h-full w-full flex-col gap-1.5 rounded-xl border-2 bg-surface p-4 text-left ${
    active ? "border-accent" : status === "stopped" ? "border-bad" : status === "late" ? "border-warn" : status === "unknown" ? "border-dashed border-line" : "border-line"
  }`;
  const body = (
    <>
      <header className="flex items-start gap-2">
        <StatusGlyph status={status} className="mt-1" />
        <div className="min-w-0 flex-1">
          <h3 className="font-semibold text-fg">{title}</h3>
          <p className="text-xs text-fg-muted">{subtitle}</p>
        </div>
        {badge}
      </header>
      {children}
    </>
  );
  return onOpen ? (
    <button type="button" onClick={onOpen} aria-label={openLabel} aria-expanded={active} className={`${cls} hover:border-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent`}>
      {body}
    </button>
  ) : (
    <article className={cls}>{body}</article>
  );
}
