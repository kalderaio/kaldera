/**
 * Live updates from the catalogue's stream: "assessment" and "level" messages refresh what shows
 * them; a reconnection refetches everything, since changes meanwhile were not delivered.
 */
import { useQueryClient } from "@tanstack/react-query";
import { useCatalogueStream } from "@openkaldera/sdk";
import { applyAssessment } from "./assessments";
import { assessmentSchema } from "./schemas";

export function useAssessmentStream(volcano: string | null): void {
  const qc = useQueryClient();
  useCatalogueStream((m) => {
    if (m.event === "reconnect") {
      void qc.invalidateQueries({ queryKey: ["events", "assessments"] });
      void qc.invalidateQueries({ queryKey: ["events", "activity-levels"] });
      return;
    }
    if (m.event === "assessment") {
      const a = assessmentSchema.safeParse(m.data);
      if (!a.success || (volcano && a.data.volcano !== volcano)) return;
      // The stream's copy has no evidence or history: refetch the full one if it is open.
      void qc.invalidateQueries({ queryKey: ["events", "assessments", "one", a.data.id] });
      applyAssessment(qc, a.data);
      return;
    }
    if (m.event === "level") void qc.invalidateQueries({ queryKey: ["events", "activity-levels"] });
  }, true);
}
