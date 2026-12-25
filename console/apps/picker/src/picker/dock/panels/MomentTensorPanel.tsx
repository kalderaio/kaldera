/** The open event's moment tensors in the side panel: the same view as the event page, narrow. */
import { useT } from "@openkaldera/app-sdk";
import { pickerMessages } from "../../../messages";
import { MomentTensorView } from "../../../events/momentTensor/MomentTensorView";
import type { DockContext } from "../context";
import { PanelNote } from "./toolkit";

export function MomentTensorPanel({ ctx }: { ctx: DockContext }) {
  const t = useT(pickerMessages);
  const e = ctx.event;
  if (!e) return <PanelNote title={t("mtNoEvent")} body={t("mtNoEventBody")} />;
  const labelOf = (sid: string) => ctx.tracks.find((x) => x.sid === sid)?.label ?? sid.replace(/^FDSN:/, "").replace(/_+/g, " ");
  return (
    <div className="p-[var(--d-pad)] text-sm">
      <MomentTensorView event={e} timeZone={ctx.timeZone} labelOf={labelOf} onChanged={ctx.onEventChanged} compact />
    </div>
  );
}
