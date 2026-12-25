import { Badge } from "@openkaldera/ui";
import type { Delivery, Notice } from "../api/schemas";
import { useAT } from "../text";

export function StatusBadge({ notice }: { notice: Pick<Notice, "status" | "corrected_by"> }) {
  const t = useAT();
  if (notice.status === "sent" && notice.corrected_by) return <Badge tone="warn">{t("status_corrected")}</Badge>;
  return <Badge tone={notice.status === "sent" ? "ok" : notice.status === "pending_approval" ? "info" : "neutral"}>{t(`status_${notice.status}`)}</Badge>;
}

const KNOWN = ["gateway_stub", "aftn_disabled", "no_contact", "broadcast_approval", "broadcast_unavailable", "broadcast_refused", "mailbox_full", "mailbox_not_found", "spam_blocked", "undeliverable", "unreachable", "rate_limited", "provider_auth", "no_address", "opted_out", "no_opt_in", "suppressed"] as const;

export function useReasonText() {
  const t = useAT();
  return (reason: string) => {
    if (!reason) return "";
    const [code, ...rest] = reason.split(": ");
    const known = KNOWN.find((k) => k === code);
    const base = known ? t(`reason_${known}`) : code!;
    return rest.length ? `${base} (${rest.join(": ")})` : base;
  };
}

export function DeliveryBadge({ d }: { d: Delivery }) {
  const t = useAT();
  const tone = d.status === "failed" ? "bad" : d.status === "excluded" ? "warn" : ["delivered", "read"].includes(d.status) || (d.channel === "aftn" && d.status === "sent") ? "ok" : d.status === "cancelled" ? "neutral" : "info";
  const label = d.channel === "aftn" && d.status === "sent" ? t("dstatus_accepted") : t(`dstatus_${d.status}`);
  return <Badge tone={tone}>{label}</Badge>;
}
