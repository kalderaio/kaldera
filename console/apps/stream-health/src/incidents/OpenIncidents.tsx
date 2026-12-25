/** The open incidents gathered by cause, expanded on demand, narrowed to a layer from the ladder. */
import { useMemo, useState } from "react";
import { X } from "lucide-react";
import { useT } from "@openkaldera/app-sdk";
import type { HealthReport } from "@openkaldera/sdk";
import { Button, Container, StatusGlyph } from "@openkaldera/ui";
import { streamHealthMessages } from "../messages";
import { layerName } from "../shared/labels";
import { groupIncidents } from "./group";
import { IncidentGroupRow } from "./IncidentGroupRow";

export function OpenIncidents({ report, layer, onLayer, now, onInspect }: { report: HealthReport; layer: string | null; onLayer: (l: string | null) => void; now: number; onInspect: (sid: string) => void }) {
  const t = useT(streamHealthMessages);
  const groups = useMemo(() => groupIncidents(report.open, layer), [report.open, layer]);
  const streamIds = useMemo(() => new Set(report.streams.map((s) => s.sid)), [report.streams]);
  const [open, setOpen] = useState<Set<string>>(() => new Set());
  const shown = groups.reduce((n, g) => n + g.incidents.length, 0);
  const toggle = (key: string) =>
    setOpen((s) => {
      const next = new Set(s);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  return (
    <Container
      flush
      title={t("openTitle", { count: shown })}
      description={report.open.length ? t("openDescription", { causes: groups.length }) : undefined}
      actions={
        layer && (
          <Button size="sm" variant="secondary" onClick={() => onLayer(null)}>
            {t("filteredTo", { layer: layerName(layer) })}
            <X aria-hidden className="size-3.5" />
          </Button>
        )
      }
    >
      {report.open.length === 0 ? (
        <p className="flex items-center gap-2 px-[var(--d-pad)] py-[min(1rem,var(--d-pad))] text-sm text-fg-muted">
          <StatusGlyph status="ok" />
          {t("noOpen")}
        </p>
      ) : (
        <ul>
          {groups.map((g) => (
            <IncidentGroupRow key={g.key} group={g} now={now} open={open.has(g.key)} onToggle={() => toggle(g.key)} streamIds={streamIds} onInspect={onInspect} />
          ))}
        </ul>
      )}
    </Container>
  );
}
