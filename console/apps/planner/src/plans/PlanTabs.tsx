import { GanttChart, LayoutGrid } from "lucide-react";
import { useCurrentApp } from "@openkaldera/app-sdk";
import { usePT } from "../shared/text";
import { ViewTabs } from "../shared/ViewTabs";

/** Survey plans as cards, or all of them on one timeline. */
export function PlanTabs() {
  const t = usePT();
  const base = useCurrentApp()?.basePath ?? "/planner";
  return (
    <ViewTabs
      label={t("planViews")}
      tabs={[
        { to: `${base}/plans`, icon: LayoutGrid, label: t("plansList") },
        { to: `${base}/plans/roadmap`, icon: GanttChart, label: t("roadmapTitle") },
      ]}
    />
  );
}
