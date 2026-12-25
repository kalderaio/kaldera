import { Badge, type Tone } from "@openkaldera/ui";
import type { MaintenanceState } from "../model/domain";
import { usePT } from "../shared/text";

export const STATE_TONE: Record<MaintenanceState, Tone> = { overdue: "bad", due_soon: "warn", ok: "ok", never: "neutral" };
export const STATE_FILL: Record<MaintenanceState, string> = { overdue: "var(--c-bad)", due_soon: "var(--c-warn)", ok: "var(--c-ok)", never: "var(--c-fg-subtle)" };

export function MaintenanceStateBadge({ state }: { state: MaintenanceState }) {
  const t = usePT();
  return <Badge tone={STATE_TONE[state]}>{t(`mstate_${state}`)}</Badge>;
}
