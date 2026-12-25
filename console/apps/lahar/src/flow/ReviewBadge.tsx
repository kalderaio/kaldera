import { Badge } from "@openkaldera/ui";
import type { ReviewState } from "../api/schemas";
import { useLT } from "../shared/frame";

const TONE = { pending: "bad", confirmed: "warn", rejected: "neutral" } as const;

export function ReviewBadge({ status }: { status: ReviewState }) {
  const t = useLT();
  return <Badge tone={TONE[status]}>{t(`review_${status}`)}</Badge>;
}
