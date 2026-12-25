import { Footprints, StickyNote, Wrench } from "lucide-react";
import { format } from "@openkaldera/i18n";
import { registryMessages } from "../messages";
import type { WorkKind, WorkRecord } from "./model";

/** The icon and colours of each kind of work record, shared by the timeline and the details panel. */
export const KIND_ICON = { maintenance: Wrench, visit: Footprints, note: StickyNote } as const;
export const KIND_DOT: Record<WorkKind, string> = {
  maintenance: "bg-warn-soft text-warn border-warn/40",
  visit: "bg-accent-soft text-accent border-accent/40",
  note: "bg-surface-2 text-fg-muted border-line",
};
export const KIND_TONE = { maintenance: "warn", visit: "info", note: "neutral" } as const;

/** "Cleaning" for maintenance with a work type, else the kind ("Visit"). */
export function kindLabel(r: WorkRecord): string {
  const k = r.entry.kind as WorkKind;
  return k === "maintenance" && r.entry.work_type ? format(registryMessages, `wlWork_${r.entry.work_type}` as never) : format(registryMessages, `wlKind_${k}` as never);
}
