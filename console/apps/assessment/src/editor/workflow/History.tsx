/** Every step the report went through: who, when, and what they said (returns and withdrawals carry a reason). */
import { useT } from "@openkaldera/app-sdk";
import { formatInstant } from "@openkaldera/wavecharts";
import type { Transition } from "../../api/schemas";
import { assessmentMessages } from "../../messages";

const KEY: Record<string, "trCreate" | "trUpdate" | "trRefresh" | "trSubmit" | "trReturn" | "trPublish" | "trWithdraw"> = {
  create: "trCreate",
  update: "trUpdate",
  refresh: "trRefresh",
  submit: "trSubmit",
  return: "trReturn",
  publish: "trPublish",
  withdraw: "trWithdraw",
};

export function History({ items, tz }: { items: Transition[]; tz: string }) {
  const t = useT(assessmentMessages);
  // Saves are many and alike: the latest of a run of saves stands for it.
  const shown = items.filter((x, i) => !(x.transition === "update" && items[i + 1]?.transition === "update"));
  if (!shown.length) return <p className="text-sm text-fg-muted">{t("historyEmpty")}</p>;
  return (
    <ol className="relative ms-1.5 border-s border-line">
      {[...shown].reverse().map((x) => (
        <li key={x.seq} className="mb-3 ms-4 last:mb-0">
          <span aria-hidden className="absolute -start-[5px] mt-1.5 size-2.5 rounded-full border-2 border-surface bg-fg-subtle" />
          <p className="text-sm text-fg">
            <span className="font-semibold">{KEY[x.transition] ? t(KEY[x.transition]!) : x.transition}</span>
            <span className="text-fg-muted"> · {x.actor} · {formatInstant(Date.parse(x.at), tz, false).slice(5, 16)}</span>
          </p>
          {x.comment && <p className="mt-0.5 rounded-md bg-surface-2 px-2 py-1 text-sm text-fg-muted">“{x.comment}”</p>}
        </li>
      ))}
    </ol>
  );
}
