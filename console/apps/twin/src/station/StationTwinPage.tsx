/**
 * One station's twin: structure, desired against reported, condition and its forecasts, maintenance and every change,
 * all readable as of any time in the replay window, with the way into the apps that own each part.
 */
import { useMemo } from "react";
import { Link, useParams, useSearchParams } from "react-router";
import { ExternalLink } from "lucide-react";
import { useNetwork } from "@openkaldera/registry";
import { buttonClass, EmptyState, ErrorState, Loading, Tabs, tabId, Verdict } from "@openkaldera/ui";
import { useGraph, useSnapshot, useTimeline } from "../api/client";
import type { NodeState } from "../api/schemas";
import { TimeSlider, useAsOf } from "../shared/AsOf";
import { FRESH, conditionText, nodeLabel, reasonText, useTT } from "../shared/condition";
import { TwinPage } from "../shared/TwinPage";
import { ConditionTab } from "./Condition";
import { HistoryTab } from "./History";
import { MaintenanceTab } from "./Maintenance";
import { DesiredReported, PathStrip, Structure } from "./Overview";

const TABS = ["overview", "condition", "maintenance", "history"] as const;
type Tab = (typeof TABS)[number];
const TAB_KEY = { overview: "tabOverview", condition: "tabCondition", maintenance: "tabMaintenance", history: "tabHistory" } as const;

export function StationTwinPage() {
  const t = useTT();
  const { id = "" } = useParams();
  const [params, setParams] = useSearchParams();
  const tab = (TABS as readonly string[]).includes(params.get("tab") ?? "") ? (params.get("tab") as Tab) : "overview";
  const { at, setAt, days, setDays } = useAsOf();
  const graph = useGraph();
  const snap = useSnapshot(at);
  const tl = useTimeline(days);
  const net = useNetwork();
  const states = useMemo(() => new Map<string, NodeState>((snap.data?.nodes ?? []).map((n) => [n.id, n])), [snap.data]);
  const node = graph.data?.nodes.find((n) => n.id === id && n.kind === "station");

  if (graph.isPending) return <TwinPage title={id}><Loading label={t("loading")} /></TwinPage>;
  if (graph.isError) return <TwinPage title={id}><ErrorState error={graph.error} onRetry={() => graph.refetch()} /></TwinPage>;
  if (!node) return <TwinPage title={id}><EmptyState title={t("stationMissing", { id })} description={t("stationMissingHint")} /></TwinPage>;

  const g = graph.data;
  const byId = new Map(g.nodes.map((n) => [n.id, n]));
  const nameOf = (x: string) => nodeLabel(t, byId.get(x), x);
  const state = states.get(id);
  const c = state?.condition ?? "unknown";
  const site = net.data?.sites.find((s) => s.id === node.site_id);
  const qcStation = `${site?.network_code || "XX"}_${id}`;
  const panelId = "station-twin-panel";

  return (
    <TwinPage
      title={`${node.label} · ${node.sub}`}
     
      actions={
        <>
          <Link to={`/stations/${encodeURIComponent(id)}`} className={buttonClass("secondary", "sm")}><ExternalLink aria-hidden className="size-4" />{t("openStations")}</Link>
          <Link to={`/network/sites/${encodeURIComponent(node.site_id)}`} className={buttonClass("ghost", "sm")}>{t("openNetwork")}</Link>
          <Link to="/planner/maintenance" className={buttonClass("ghost", "sm")}>{t("openPlanner")}</Link>
        </>
      }
      toolbar={<TimeSlider timeline={tl.data} ids={[id]} at={at} onAt={setAt} days={days} onDays={setDays} compact />}
    >
      <div className="mb-4">
        <Verdict status={FRESH[c]} detail={(state?.reasons ?? []).map((r) => reasonText(t, r, nameOf)).join(" · ") || undefined}>
          {t("stationVerdict", { station: node.label, condition: conditionText(t, c) })}
        </Verdict>
      </div>
      <div className="mb-4 min-w-0 overflow-x-auto">
        <PathStrip graph={g} id={id} states={states} />
      </div>
      <Tabs label={t("stationTabs")} panelId={panelId} value={tab} onChange={(v) => setParams((p) => { const n = new URLSearchParams(p); if (v === "overview") n.delete("tab"); else n.set("tab", v); return n; }, { replace: true })} tabs={TABS.map((x) => ({ id: x, label: t(TAB_KEY[x]) }))} />
      <div role="tabpanel" id={panelId} aria-labelledby={tabId(panelId, tab)} className="pt-4">
        {tab === "overview" && (
          <div className="grid gap-4 xl:grid-cols-2">
            <DesiredReported id={id} state={state} asOf={!!at} />
            <Structure doc={net.data} siteId={node.site_id} states={states} graph={g} />
          </div>
        )}
        {tab === "condition" && <ConditionTab id={id} qcStation={qcStation} state={state} asOf={!!at} where={node.label} />}
        {tab === "maintenance" && <MaintenanceTab id={id} siteId={node.site_id} where={node.label} />}
        {tab === "history" && <HistoryTab graph={g} id={id} days={days} at={at} />}
      </div>
    </TwinPage>
  );
}
