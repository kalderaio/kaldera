import { StatusBadge } from "@openkaldera/ui";
import { HEALTH_STATUS, type Health } from "../model";
import { useAcquisitionT } from "../text";

export function HealthBadge({ health }: { health: Health }) {
  const t = useAcquisitionT();
  return <StatusBadge status={HEALTH_STATUS[health]}>{t(`health_${health}`)}</StatusBadge>;
}
