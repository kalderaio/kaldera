/** The query's figures at a glance, above the chart: latest value, range, mean, samples and gaps. */
import clsx from "clsx";
import { formatNumber, useT } from "@kalderaio/app-sdk";
import { formatDateTime } from "@kalderaio/sdk";
import { dataMessages } from "../messages";
import type { Summary } from "./series";

export function SummaryStrip({ summary, unit, count, capped }: { summary: Summary | null; unit: string; count: number; capped: boolean }) {
  const t = useT(dataMessages);
  const num = (v: number) => formatNumber(v, { maximumFractionDigits: 3 });
  const items: { label: string; value: string; hint?: string; tone?: "warn" }[] = summary
    ? [
        { label: t("latest"), value: `${num(summary.latest)} ${unit}`.trim(), hint: formatDateTime(summary.latestAt) },
        { label: t("rangeMinMax"), value: `${num(summary.min)} … ${num(summary.max)}`, hint: unit },
        { label: t("mean"), value: num(summary.mean), hint: unit },
        { label: t("samples"), value: formatNumber(count), hint: capped ? t("capped", { max: count }) : undefined, tone: capped ? "warn" : undefined },
        { label: t("gaps"), value: formatNumber(summary.gaps), hint: summary.gaps ? t("gapsHint") : t("noGaps"), tone: summary.gaps ? "warn" : undefined },
      ]
    : [];
  if (!items.length) return null;
  return (
    <dl className="grid grid-cols-2 divide-line border-b border-line sm:grid-cols-3 lg:grid-cols-5 lg:divide-x">
      {items.map((x) => (
        <div key={x.label} className="min-w-0 px-5 py-3">
          <dt className="type-eyebrow">{x.label}</dt>
          <dd className={clsx("mt-1 truncate text-lg font-semibold tabular-nums", x.tone === "warn" ? "text-warn" : "text-fg")}>{x.value}</dd>
          {x.hint && <dd className="truncate text-xs text-fg-muted">{x.hint}</dd>}
        </div>
      ))}
    </dl>
  );
}
