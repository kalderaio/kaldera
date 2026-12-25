/** Each type's count now beside the previous period's, as paired bars with the change, largest first. */
import { formatNumber, useT } from "@openkaldera/app-sdk";
import type { Snapshot } from "../../api/schemas";
import { assessmentMessages } from "../../messages";
import { Trend } from "./EvidenceTiles";

export function TypeComparison({ s, typeInfo }: { s: Snapshot; typeInfo: (code: string) => { name: string; color: string } }) {
  const t = useT(assessmentMessages);
  const codes = [...new Set([...Object.keys(s.totals.by_type), ...Object.keys(s.previous.by_type)])];
  const rows = codes
    .map((c) => ({ code: c, now: s.totals.by_type[c] ?? 0, before: s.previous.by_type[c] ?? 0, ...typeInfo(c) }))
    .filter((r) => r.now || r.before)
    .sort((a, b) => b.now - a.now || b.before - a.before);
  const top = Math.max(1, ...rows.map((r) => Math.max(r.now, r.before)));
  if (!rows.length) return <p className="text-sm text-fg-muted">{t("noEventsInPeriod")}</p>;
  return (
    <table className="w-full text-sm">
      <caption className="sr-only">{t("byTypeCaption")}</caption>
      <thead>
        <tr className="text-xs text-fg-muted">
          <th scope="col" className="pb-1 text-start font-medium">{t("colType")}</th>
          <th scope="col" className="pb-1 text-start font-medium">{t("colThisPeriod")}</th>
          <th scope="col" className="pb-1 text-end font-medium">{t("colChange")}</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.code} className="border-t border-line">
            <th scope="row" className="py-1.5 pe-3 text-start font-normal">
              <span className="inline-flex items-center gap-1.5">
                <span aria-hidden className="size-2.5 rounded-sm" style={{ backgroundColor: r.color }} />
                <span className="font-semibold text-fg" title={r.name}>{r.code}</span>
              </span>
            </th>
            <td className="w-full py-1.5">
              <div className="flex flex-col gap-0.5">
                <span className="flex items-center gap-2">
                  <span aria-hidden className="h-2.5 rounded-sm" style={{ width: `${(70 * r.now) / top}%`, minWidth: r.now ? 2 : 0, backgroundColor: r.color }} />
                  <span className="text-xs tabular-nums text-fg">{formatNumber(r.now)}</span>
                </span>
                <span className="flex items-center gap-2" title={t("previousPeriod")}>
                  <span aria-hidden className="h-1.5 rounded-sm bg-fg-subtle/50" style={{ width: `${(70 * r.before) / top}%`, minWidth: r.before ? 2 : 0 }} />
                  <span className="text-xs tabular-nums text-fg-muted">{t("previousShort", { n: formatNumber(r.before) })}</span>
                </span>
              </div>
            </td>
            <td className="py-1.5 ps-3 text-end"><Trend now={r.now} before={r.before} /></td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
