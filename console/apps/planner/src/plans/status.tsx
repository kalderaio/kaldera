import { Badge, type Tone } from "@kalderaio/ui";
import type { PlanStatus } from "../model/domain";
import type { GanttTone } from "../shared/Gantt";
import { usePT } from "../shared/text";

const BADGE: Record<PlanStatus, Tone> = { draft: "neutral", proposed: "warn", approved: "info", in_progress: "info", done: "ok", cancelled: "neutral" };
export const PLAN_TONE: Record<PlanStatus, GanttTone> = { draft: "muted", proposed: "warn", approved: "info", in_progress: "accent", done: "ok", cancelled: "muted" };

export function PlanStatusBadge({ status }: { status: PlanStatus }) {
  const t = usePT();
  return <Badge tone={BADGE[status]}>{t(`planStatus_${status}`)}</Badge>;
}
