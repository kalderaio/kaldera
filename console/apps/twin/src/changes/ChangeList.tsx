import { Activity, Box, CalendarCheck, Cpu, FileCog, Network, Siren, StickyNote, type LucideIcon } from "lucide-react";
import { Badge, EmptyState, Loading, When } from "@openkaldera/ui";
import type { Change, ChangeKind, ChangeSource, TwinGraph } from "../api/schemas";
import { ConditionGlyph, conditionText, nodeLabel, reasonText, useTT, type TT } from "../shared/condition";

const KIND_ICON: Record<ChangeKind, LucideIcon> = { condition: Activity, config: FileCog, firmware: Cpu, equipment: Box, structure: Network, visit: CalendarCheck, incident: Siren, note: StickyNote };
const SOURCE_KEY: Record<ChangeSource, "srcTwin" | "srcRegistry" | "srcDevice" | "srcHealth" | "srcQc" | "srcPlanner" | "srcFleet"> = { twin: "srcTwin", registry: "srcRegistry", device: "srcDevice", health: "srcHealth", qc: "srcQc", planner: "srcPlanner", fleet: "srcFleet" };
export const sourceText = (t: TT, s: ChangeSource) => t(SOURCE_KEY[s]);
const KIND_KEY: Record<ChangeKind, "ckCondition" | "ckConfig" | "ckFirmware" | "ckEquipment" | "ckStructure" | "ckVisit" | "ckIncident" | "ckNote"> = { condition: "ckCondition", config: "ckConfig", firmware: "ckFirmware", equipment: "ckEquipment", structure: "ckStructure", visit: "ckVisit", incident: "ckIncident", note: "ckNote" };
export const changeKindText = (t: TT, k: ChangeKind) => t(KIND_KEY[k]);

const isCondition = (v: string): v is "ok" | "degraded" | "down" | "unknown" => ["ok", "degraded", "down", "unknown"].includes(v);

/** One change in words: what happened, from what to what. */
export function changeText(t: TT, c: Change, nameOf: (id: string) => string): string {
  switch (c.kind) {
    case "condition": {
      const why = c.summary ? c.summary.split(" ").filter(Boolean).map((r) => reasonText(t, r, nameOf)).join(", ") : "";
      const move = isCondition(c.from) && isCondition(c.to) ? t("changeCondition", { from: conditionText(t, c.from), to: conditionText(t, c.to) }) : c.summary;
      return why && c.to !== "ok" ? `${move} · ${why}` : move;
    }
    case "config":
      return t("changeConfig", { from: c.from, to: c.to });
    case "firmware":
      return t("changeFirmware", { from: c.from, to: c.to });
    case "visit":
      return c.summary === "recentre" ? t("changeRecentre", { component: c.to }) : [c.summary, c.to].filter(Boolean).join(" · ");
    case "incident":
      return c.to === "resolved" ? t("changeIncidentResolved", { reason: c.summary }) : t("changeIncidentOpen", { reason: c.summary });
    default:
      return c.summary;
  }
}

export function ChangeList({ graph, changes, loading, compact }: { graph: TwinGraph; changes: Change[]; loading?: boolean; compact?: boolean }) {
  const t = useTT();
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const nameOf = (id: string) => nodeLabel(t, byId.get(id), id);
  if (loading) return <Loading label={t("loading")} />;
  if (changes.length === 0) return <EmptyState title={t("changesNone")} description={t("changesNoneHint")} />;
  return (
    <ol className="divide-y divide-line">
      {changes.map((c) => {
        const Icon = KIND_ICON[c.kind];
        return (
          <li key={c.id} className={compact ? "flex gap-2.5 px-4 py-2" : "flex gap-3 px-5 py-2"}>
            <span className="mt-0.5 grid size-7 shrink-0 place-items-center rounded-md bg-surface-2">
              {c.kind === "condition" && isCondition(c.to) ? <ConditionGlyph condition={c.to} /> : <Icon aria-hidden className="size-3.5 text-fg-muted" />}
            </span>
            <div className={compact ? "min-w-0 flex-1" : "grid min-w-0 flex-1 gap-x-4 gap-y-0.5 lg:grid-cols-[minmax(0,18rem)_minmax(0,1fr)_auto] lg:items-center"}>
              <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                <span className="text-sm font-medium text-fg">{c.node_id ? nameOf(c.node_id) : c.ref || sourceText(t, c.source)}</span>
                <span className="text-xs text-fg-muted"><When at={c.at} /></span>
              </div>
              <p className="break-words text-sm text-fg-muted">{changeText(t, c, nameOf)}</p>
              {!compact && (
                <div className="flex flex-wrap items-center gap-1.5 text-xs text-fg-subtle">
                  <Badge tone="neutral">{sourceText(t, c.source)}</Badge>
                  <span>{changeKindText(t, c.kind)}</span>
                  {c.actor && <span>· {c.actor}</span>}
                </div>
              )}
            </div>
          </li>
        );
      })}
    </ol>
  );
}
