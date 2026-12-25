import type { Notice } from "../api/schemas";
import { useAT } from "../text";

/** Delivered, waiting and failed recipients of a notice as one thin bar. */
export function DeliveryBar({ totals }: { totals: NonNullable<Notice["delivery"]> }) {
  const t = useAT();
  const pct = (n: number) => `${(100 * n) / Math.max(1, totals.total)}%`;
  return (
    <span role="img" aria-label={t("deliveryBarLabel", { delivered: totals.delivered, pending: totals.pending, failed: totals.failed, total: totals.total })} className="flex h-2 w-full overflow-hidden rounded-full bg-surface-2">
      <span className="h-full bg-ok" style={{ width: pct(totals.delivered) }} />
      <span className="h-full bg-info" style={{ width: pct(totals.pending) }} />
      <span className="h-full bg-bad" style={{ width: pct(totals.failed) }} />
    </span>
  );
}
