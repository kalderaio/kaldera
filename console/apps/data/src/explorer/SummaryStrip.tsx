/** The query's figures at a glance, above the chart: latest value, range, mean, samples and gaps. */
import clsx from "clsx";
import { formatNumber, useT } from "@openkaldera/app-sdk";
import { formatDateTime } from "@openkaldera/sdk";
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
    <dl className="flex flex-wrap items-baseline gap-x-[var(--d-gap-l)] gap-y-1 text-xs">
      {items.map((x) => (
        <div key={x.label} className="flex min-w-0 flex-wrap items-baseline gap-x-1.5">
          <dt className="text-fg-muted">{x.label}</dt>
          <dd className={clsx("text-sm font-semibold tabular-nums", x.tone === "warn" ? "text-warn" : "text-fg")}>{x.value}</dd>
          {x.hint && <dd className="text-fg-muted">{x.hint}</dd>}
        </div>
      ))}
    </dl>
  );
}
