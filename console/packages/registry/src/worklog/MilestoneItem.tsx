import { ArrowRightLeft } from "lucide-react";
import { formatDateTime, useT } from "@openkaldera/i18n";
import { registryMessages } from "../messages";
import { lifecycleLabel } from "../sites";
import type { Milestone } from "./model";

/** An asset's state change on its timeline: a small line, not a card, between the work records. */
export function MilestoneItem({ m }: { m: Milestone }) {
  const t = useT(registryMessages);
  const what = m.to === "created" ? t("wlMilestoneCreated") : lifecycleLabel(m.to);
  return (
    <li className="relative mb-3 ms-7 flex min-h-8 items-center">
      <span aria-hidden className="absolute -start-[2.4rem] flex size-6 items-center justify-center rounded-full border border-line bg-surface text-fg-muted">
        <ArrowRightLeft className="size-3.5" />
      </span>
      <p className="text-sm text-fg-muted">
        <span className="font-medium text-fg">{what}</span>
        {m.place && <> · {t("wlAtPlace", { place: m.place.label })}</>}
        <span className="tabular-nums"> · {formatDateTime(m.when, { timeStyle: "short" })}</span>
        {m.note && <span className="block text-xs">{m.note}</span>}
      </p>
    </li>
  );
}
