import { clsx } from "clsx";
import { useMemo } from "react";
import type { Schedule } from "../api/schemas";
import { complianceByMonth, complianceRate } from "../model/maintenance";
import { fmt, usePT } from "../shared/text";
import { placeKey, useInfrastructure } from "../shared/infrastructure";
import { useToday } from "../shared/usePlanner";

const cellTone = (rate: number | null) => (rate === null ? "bg-surface-2" : rate >= 0.999 ? "bg-ok/70" : rate >= 0.75 ? "bg-warn/60" : "bg-bad/70");

/** On-time share of maintenance visits per station and month: a table drawn as a heat strip. */
export function ComplianceHeat({ schedules, months = 12 }: { schedules: Schedule[]; months?: number }) {
  const t = usePT();
  const todayDay = useToday();
  const infra = useInfrastructure();
  const rows = useMemo(() => {
    const by = new Map<string, Schedule["log"]>();
    for (const s of schedules) by.set(placeKey(s), [...(by.get(placeKey(s)) ?? []), ...s.log]);
    return [...by].sort(([a], [b]) => a.localeCompare(b)).map(([station, logs]) => ({ station, months: complianceByMonth(logs, todayDay, months), rate: complianceRate(logs.filter((l) => l.day >= complianceByMonth([], todayDay, months)[0]!.month)) }));
  }, [schedules, todayDay, months]);
  if (rows.length === 0) return null;
  const heads = rows[0]!.months.map((m) => m.month);
  return (
    <div className="max-h-[32rem] overflow-auto [scrollbar-width:thin]">
      <table className="w-full min-w-[36rem] table-fixed border-separate border-spacing-0.5 text-xs">
        <caption className="sr-only">{t("complianceCaption", { months })}</caption>
        <thead className="sticky top-0 bg-surface">
          <tr>
            <th scope="col" className="w-44 text-start font-medium text-fg-muted">{t("station")}</th>
            {heads.map((m) => (
              <th key={m} scope="col" className="font-medium text-fg-muted">{fmt.monthShort(m)}</th>
            ))}
            <th scope="col" className="w-16 text-end font-medium text-fg-muted">{t("onTime")}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.station}>
              <th scope="row" className="truncate pe-2 text-start font-normal text-fg" title={infra.place(r.station).label}>{infra.place(r.station).label}</th>
              {r.months.map((m) => {
                const rate = m.done ? m.onTime / m.done : null;
                const text = m.done ? t("complianceCell", { onTime: m.onTime, done: m.done }) : t("complianceNone");
                return (
                  <td key={m.month} title={`${fmt.month(m.month)}: ${text}`} className={clsx("h-6 rounded-sm text-center", cellTone(rate))}>
                    <span className="sr-only">{text}</span>
                  </td>
                );
              })}
              <td className={clsx("text-end font-medium tabular-nums", r.rate === null ? "text-fg-subtle" : r.rate >= 0.9 ? "text-ok" : r.rate >= 0.75 ? "text-warn" : "text-bad")}>{r.rate === null ? "—" : fmt.pct(r.rate)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <ul aria-hidden className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-fg-muted">
        <li className="inline-flex items-center gap-1.5"><span className="size-2.5 rounded-sm bg-ok/70" />{t("complianceAll")}</li>
        <li className="inline-flex items-center gap-1.5"><span className="size-2.5 rounded-sm bg-warn/60" />{t("complianceSome")}</li>
        <li className="inline-flex items-center gap-1.5"><span className="size-2.5 rounded-sm bg-bad/70" />{t("complianceMost")}</li>
        <li className="inline-flex items-center gap-1.5"><span className="size-2.5 rounded-sm bg-surface-2" />{t("complianceNone")}</li>
      </ul>
    </div>
  );
}
