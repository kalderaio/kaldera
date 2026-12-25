/**
 * The catalogue's live changes, from the tab's one shared catalogue stream (the SDK's subscribeCatalogue).
 * After a reconnection the lists are refetched, since changes meanwhile were not delivered.
 */
import { useQueryClient } from "@tanstack/react-query";
import { useCatalogueStream } from "@openkaldera/sdk";
import { alertSchema, applyAlert } from "./alerts";
import { applyChange, type ChangeAction } from "./events";
import { eventSchema, type CatalogEvent } from "./schemas";

const ACTIONS = new Set<string>(["create", "update", "delete", "restore", "measure", "locate", "classify"]);

/** Follows one catalogue's changes for one volcano; onChange is called for each event change. */
export function useEventStream(volcano: string | null, onChange?: (action: ChangeAction, e: CatalogEvent) => void, catalogue = "main"): void {
  const qc = useQueryClient();
  useCatalogueStream((m) => {
    if (m.event === "reconnect") {
      void qc.invalidateQueries({ queryKey: ["events"] });
      return;
    }
    if (m.event === "alert") {
      const a = alertSchema.safeParse(m.data);
      if (a.success && a.data.volcano === volcano) applyAlert(qc, a.data);
      return;
    }
    if (!ACTIONS.has(m.event)) return;
    const parsed = eventSchema.safeParse(m.data);
    if (!parsed.success || parsed.data.volcano !== volcano || parsed.data.catalogue !== catalogue) return;
    const action = m.event as ChangeAction;
    applyChange(qc, action, parsed.data);
    void qc.invalidateQueries({ queryKey: ["events", "seismicity"] });
    void qc.invalidateQueries({ queryKey: ["events", "statistics"] });
    void qc.invalidateQueries({ queryKey: ["events", "alert-rules"] });
    void qc.invalidateQueries({ queryKey: ["events", "hypocenters"] });
    onChange?.(action, parsed.data);
  }, !!volcano, catalogue);
}
