import { Badge, type Tone } from "@openkaldera/ui";
import type { PlanStatus } from "../model/domain";
import { usePT } from "../shared/text";

const BADGE: Record<PlanStatus, Tone> = { draft: "neutral", proposed: "warn", approved: "info", in_progress: "info", done: "ok", cancelled: "neutral" };

export function PlanStatusBadge({ status }: { status: PlanStatus }) {
  const t = usePT();
  return <Badge tone={BADGE[status]}>{t(`planStatus_${status}`)}</Badge>;
}
