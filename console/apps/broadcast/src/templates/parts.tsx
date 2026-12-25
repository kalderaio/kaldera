import { clsx } from "clsx";
import { CalendarClock, CloudFog, Construction, FileText, Footprints, Mountain, Users, type LucideIcon } from "lucide-react";
import { Status } from "@openkaldera/ui";
import type { Purpose, TemplateStatus, WaApproval } from "../api/schemas";
import { useBT } from "../text";

export const PURPOSE_ICON: Record<Purpose, LucideIcon> = {
  activity_level: Mountain,
  ashfall: CloudFog,
  road_closure: Construction,
  evacuation: Footprints,
  drill: CalendarClock,
  meeting: Users,
  general: FileText,
};

const T_TONE = { draft: "neutral", in_review: "warn", approved: "ok", rejected: "bad" } as const;
export function TemplateStatusBadge({ status }: { status: TemplateStatus }) {
  const t = useBT();
  return <Status tone={T_TONE[status]}>{t(`ts_${status}`)}</Status>;
}

const WA_TONE = { not_submitted: "border-line text-fg-muted", pending: "border-warn/40 bg-warn-soft text-warn", approved: "border-ok/40 bg-ok-soft text-ok", rejected: "border-bad/40 bg-bad-soft text-bad" } as const;
export function WaApprovalChip({ status, language }: { status: WaApproval; language?: string }) {
  const t = useBT();
  return (
    <span className={clsx("inline-flex items-center gap-1 whitespace-nowrap rounded-md border px-1.5 py-0.5 text-xs font-medium", WA_TONE[status])}>
      {language && <span className="font-semibold uppercase">{language}</span>}
      {t(`wa_${status}`)}
    </span>
  );
}
