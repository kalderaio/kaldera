/** Who was told about an alert: one chip per delivery; a failure shows its error on hover. */
import clsx from "clsx";
import { ArrowUpRight, Check, Clock, X } from "lucide-react";
import { useT } from "@openkaldera/app-sdk";
import { formatInstant } from "@openkaldera/wavecharts";
import { useDeliveries, type Delivery } from "../api";
import { pickerMessages } from "../messages";
import { ChannelIcon } from "./ChannelIcon";

const STATUS = {
  sent: { cls: "border-ok/30 bg-ok-soft text-ok", Icon: Check, key: "deliverySent" },
  pending: { cls: "border-line bg-surface text-fg-muted", Icon: Clock, key: "deliveryPending" },
  failed: { cls: "border-bad/40 bg-bad-soft text-bad", Icon: X, key: "deliveryFailed" },
} as const;

export function statusOf(d: Pick<Delivery, "status">): keyof typeof STATUS {
  return d.status === "sent" || d.status === "failed" ? d.status : "pending";
}

export function Deliveries({ alertId, tz }: { alertId: string; tz: string }) {
  const t = useT(pickerMessages);
  const q = useDeliveries(alertId);
  const list = q.data ?? [];
  if (q.isError) return <p className="text-xs text-fg-muted">{t("deliveriesUnavailable")}</p>;
  if (!q.isSuccess) return null;
  if (!list.length) return <p className="text-xs text-fg-muted">{t("deliveriesNone")}</p>;
  return (
    <div>
      <p className="type-eyebrow mb-1">{t("deliveriesTitle")}</p>
      <ul className="flex flex-wrap gap-1.5">
        {list.map((d, i) => {
          const s = STATUS[statusOf(d)];
          const when = d.sent_at ? formatInstant(Date.parse(d.sent_at), tz, false) : "";
          const detail = [t(s.key), d.transition, when, d.attempts > 1 ? t("deliveryAttempts", { n: d.attempts }) : "", d.error].filter(Boolean).join(" · ");
          return (
            <li key={`${d.channel}/${d.transition}/${i}`} title={detail} className={clsx("inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-xs font-medium", s.cls)}>
              <ChannelIcon kind={d.kind} className="size-3.5" />
              <span>{d.channel}</span>
              {d.escalation && <ArrowUpRight aria-label={t("deliveryEscalation")} className="size-3.5" />}
              <s.Icon aria-hidden className="size-3.5" />
              <span className="sr-only">{detail}</span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
