/**
 * The network twin: every station, place, link and gateway coloured by its condition, at any time of the replay
 * window, with what depends on what. Tiles first, then the map or the diagram, then the replay lanes.
 */
import { useMemo } from "react";
import { Link, useSearchParams } from "react-router";
import { AlertTriangle, CalendarClock, Cable, CheckCircle2, OctagonX } from "lucide-react";
import { formatDateTime } from "@openkaldera/app-sdk";
import { Card, CardHeader, EmptyState, ErrorState, Loading, SegmentedControl, StatTile, Timeline as Lanes, Toggle } from "@openkaldera/ui";
import { useChanges, useGraph, useSnapshot, useSummary, useTimeline } from "../api/client";
import type { Condition, NodeState } from "../api/schemas";
import { TimeSlider, useAsOf, useAsOfQuery } from "../shared/AsOf";
import { ConditionDot, conditionText, nodeLabel, reasonText, useTT } from "../shared/condition";
import { DependencyGraph } from "../shared/DependencyGraph";
import { lanesFor } from "../shared/lanes";
import { useBase } from "../shared/links";
import { NetworkMap } from "../shared/NetworkMap";
import { TwinPage } from "../shared/TwinPage";
import { ChangeList } from "../changes/ChangeList";
import { NodePanel } from "./NodePanel";

const ORDER: Record<Condition, number> = { down: 0, degraded: 1, unknown: 2, planned: 3, ok: 4 };

export function NetworkPage() {
  const t = useTT();
  const base = useBase();
  const query = useAsOfQuery();
  const { at, setAt, days, setDays } = useAsOf();
  const [params, setParams] = useSearchParams();
  const view = params.get("view") === "graph" ? "graph" : "map";
  const selected = params.get("node");
  const showPower = params.get("power") === "1";
  const setParam = (k: string, v: string | null) => setParams((p) => { const n = new URLSearchParams(p); if (v) n.set(k, v); else n.delete(k); return n; }, { replace: true });

  const graph = useGraph();
  const snap = useSnapshot(at);
  const summary = useSummary(at);
  const tl = useTimeline(days);
  const anchor = at ? Date.parse(at) : Date.now();
  const changes = useChanges(new Date(anchor - 86_400_000).toISOString(), new Date(anchor).toISOString());

  const states = useMemo(() => new Map<string, NodeState>((snap.data?.nodes ?? []).map((n) => [n.id, n])), [snap.data]);
  const conditions = useMemo(() => new Map([...states].map(([k, v]) => [k, v.condition])), [states]);
  const reasons = useMemo(() => new Map([...states].map(([k, v]) => [k, v.reasons])), [states]);
  const stationIds = useMemo(() => (graph.data?.nodes ?? []).filter((n) => n.kind === "station").map((n) => n.id), [graph.data]);

  if (graph.isPending) return <TwinPage title={t("networkTitle")}><Loading label={t("loading")} /></TwinPage>;
  if (graph.isError) return <TwinPage title={t("networkTitle")}><ErrorState error={graph.error} onRetry={() => graph.refetch()} /></TwinPage>;
  const g = graph.data;
  const byId = new Map(g.nodes.map((n) => [n.id, n]));
  const nameOf = (id: string) => nodeLabel(t, byId.get(id), id);
  const s = summary.data;
  const attention = g.nodes
    .filter((n) => n.kind !== "platform" && (conditions.get(n.id) ?? "ok") !== "ok")
    .sort((a, b) => ORDER[conditions.get(a.id)!] - ORDER[conditions.get(b.id)!] || a.label.localeCompare(b.label));
  const laneIds = [...stationIds, ...g.nodes.filter((n) => n.kind === "gateway" || (n.kind === "link" && (tl.data?.nodes[n.id] ?? "").replace(/o/g, "").length > 0)).map((n) => n.id)];

  return (
    <TwinPage
      title={t("networkTitle")}
      description={t("networkDescription")}
      toolbar={<TimeSlider timeline={tl.data} ids={stationIds} at={at} onAt={setAt} days={days} onDays={setDays} />}
    >
      <div className="mb-5 grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
        <StatTile label={t("tileHealthy")} icon={CheckCircle2} tone="ok" value={s ? t("ofTotal", { n: s.stations.ok, total: s.stations.total }) : "—"} hint={t("tileHealthyHint")} />
        <StatTile label={t("tileDegraded")} icon={AlertTriangle} tone={s?.stations.degraded ? "warn" : "neutral"} value={s?.stations.degraded ?? "—"} hint={t("tileDegradedHint")} />
        <StatTile label={t("tileDown")} icon={OctagonX} tone={s?.stations.down ? "bad" : "neutral"} value={s?.stations.down ?? "—"} hint={t("tileDownHint")} />
        <StatTile label={t("tileLinksAtRisk")} icon={Cable} tone={s && s.links.degraded + s.links.down > 0 ? "warn" : "neutral"} value={s ? s.links.degraded + s.links.down : "—"} hint={s ? t("tileLinksHint", { down: s.links.down, total: s.links.total }) : undefined} />
        <Link to={`${base}/forecasts`} className="rounded-xl focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">
          <StatTile label={t("tileForecast")} icon={CalendarClock} tone={s?.forecast_issues_14d ? "warn" : "neutral"} value={s?.forecast_issues_14d ?? "—"} hint={s ? t("tileForecastHint", { open: s.open_predictions }) : undefined} />
        </Link>
      </div>

      <div className={view === "graph" ? "grid gap-4" : "grid gap-4 xl:grid-cols-[minmax(0,1fr)_22rem]"}>
        <Card className="min-w-0">
          <CardHeader
            title={view === "map" ? t("mapTitle") : t("graphTitle")}
            description={at ? t("asOfDescription", { at: formatDateTime(at, { dateStyle: "medium", timeStyle: "short" }) }) : t("liveDescription")}
            actions={
              <>
                {view === "graph" && <Toggle checked={showPower} onChange={(v) => setParam("power", v ? "1" : null)}>{t("showPower")}</Toggle>}
                <SegmentedControl label={t("viewLabel")} value={view} onChange={(v) => setParam("view", v === "map" ? null : v)} options={[{ value: "map", label: t("viewMap") }, { value: "graph", label: t("viewGraph") }]} />
              </>
            }
          />
          <div className="p-3">
            {snap.isError ? (
              <ErrorState error={snap.error} onRetry={() => snap.refetch()} />
            ) : view === "map" ? (
              <NetworkMap graph={g} conditions={conditions} reasons={reasons} selected={selected} onSelect={(id) => (byId.has(id) ? setParam("node", id) : undefined)} label={t("mapLabel")} />
            ) : (
              <DependencyGraph graph={g} conditions={conditions} selected={selected} onSelect={(id) => setParam("node", selected === id ? null : id)} hidePower={!showPower} label={t("graphLabel")} />
            )}
          </div>
        </Card>
        {selected && byId.has(selected) ? (
          <NodePanel graph={g} id={selected} state={states.get(selected)} states={states} timeline={tl.data} onSelect={(id) => setParam("node", id)} onClose={() => setParam("node", null)} query={query} />
        ) : (
          <Card>
            <CardHeader title={t("attentionTitle")} description={t("attentionDescription")} />
            {attention.length === 0 ? (
              <EmptyState title={t("attentionNone")} description={t("attentionNoneHint")} />
            ) : (
              <ul className="max-h-[70dvh] divide-y divide-line overflow-y-auto">
                {attention.map((n) => {
                  const c = conditions.get(n.id)!;
                  return (
                    <li key={n.id}>
                      <button type="button" onClick={() => setParam("node", n.id)} className="flex w-full items-start gap-2.5 px-4 py-2.5 text-start hover:bg-surface-2 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent">
                        <ConditionDot condition={c} className="mt-1.5" />
                        <span className="min-w-0">
                          <span className="block text-sm font-medium text-fg">{nameOf(n.id)}</span>
                          <span className="block text-xs text-fg-muted">{[conditionText(t, c), ...(reasons.get(n.id) ?? []).map((r) => reasonText(t, r, nameOf))].join(" · ")}</span>
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>
        )}
      </div>

      <div className="mt-4 grid gap-4 xl:grid-cols-[minmax(0,1fr)_22rem]">
        <Card className="min-w-0">
          <CardHeader title={t("replayTitle")} description={t("replayDescription", { days })} />
          <div role="group" tabIndex={0} aria-label={t("replayTitle")} className="max-h-[70dvh] overflow-y-auto p-4">
            {tl.data ? <Lanes label={t("replayTitle")} lanes={lanesFor(t, g, tl.data, laneIds)} from={Date.parse(tl.data.from)} to={Date.parse(tl.data.to) + tl.data.step_s * 1000} /> : <Loading label={t("loading")} />}
          </div>
        </Card>
        <Card className="min-w-0">
          <CardHeader title={t("recentTitle")} description={t("recentDescription")} actions={<Link to={`${base}/changes${query}`} className="text-sm text-link hover:underline">{t("recentAll")}</Link>} />
          <ChangeList graph={g} changes={(changes.data ?? []).slice(0, 8)} loading={changes.isPending} compact />
        </Card>
      </div>
    </TwinPage>
  );
}
