import { useState } from "react";
import { BellRing, Check, Megaphone } from "lucide-react";
import { Button } from "@openkaldera/ui";
import type { Alarm, DownstreamPoint, FlowEvent, River } from "../api/schemas";
import { useLaharPermissions, useLT } from "../shared/frame";
import { AckDialog } from "./AckDialog";
import { WarnDialog } from "./WarnDialog";

/** Acknowledge and Send lahar warning, for those allowed; nothing for a normal river. */
export function AlarmActions({ river, alarm, points, event, volcano, size = "sm" }: { river: River; alarm: Alarm; points: DownstreamPoint[]; event: FlowEvent | null; volcano: string; size?: "sm" | "md" }) {
  const t = useLT();
  const perms = useLaharPermissions();
  const [ack, setAck] = useState(false);
  const [warn, setWarn] = useState(false);
  const canWarn = perms.can("broadcast.messages.create") && perms.can("broadcast.templates.list");
  const canAck = perms.can("lahar.alarms.acknowledge");
  if (alarm.state === "normal" || (!canWarn && !canAck)) return null;
  return (
    <div className="flex flex-wrap items-center gap-2">
      {canAck &&
        (alarm.acknowledged ? (
          <span className="inline-flex items-center gap-1 text-xs text-fg-muted">
            <Check aria-hidden className="size-3.5 text-ok" />
            {t("acknowledgedBy", { who: alarm.acknowledged.by })}
          </span>
        ) : (
          <Button size={size} onClick={() => setAck(true)}>
            <BellRing aria-hidden className="size-4" />
            {t("acknowledge")}
          </Button>
        ))}
      {canWarn && (
        <Button size={size} variant={alarm.state === "flow" || alarm.state === "warning" ? "primary" : "secondary"} onClick={() => setWarn(true)}>
          <Megaphone aria-hidden className="size-4" />
          {t("sendWarning")}
        </Button>
      )}
      {canAck && <AckDialog open={ack} onClose={() => setAck(false)} river={river} alarm={alarm} />}
      {canWarn && <WarnDialog open={warn} onClose={() => setWarn(false)} river={river} alarm={alarm} points={points} event={event} volcano={volcano} />}
    </div>
  );
}
