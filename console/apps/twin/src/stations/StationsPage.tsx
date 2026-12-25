/** Every station's twin at a glance: condition, battery, the replay strip, and what is predicted for it. */
import { useMemo, useState } from "react";
import { Link } from "react-router";
import { CalendarClock } from "lucide-react";
import { formatNumber } from "@openkaldera/app-sdk";
import { BatteryGlyph, EmptyState, ErrorState, ListFilter, Loading, Pager, SegmentedControl, textMatches, usePaged } from "@openkaldera/ui";
import { useGraph, usePredictions, useSnapshot, useTimeline } from "../api/client";
import type { Condition } from "../api/schemas";
import { TimeSlider, useAsOf, useAsOfQuery } from "../shared/AsOf";
import { ConditionBadge, conditionColor, nodeLabel, reasonText, useTT } from "../shared/condition";
import { useBase } from "../shared/links";
import { TwinPage } from "../shared/TwinPage";
import { charCondition } from "../model/asof";

type Filter = "all" | "attention";

export function StationsPage() {
  const t = useTT();
  const base = useBase();
  const query = useAsOfQuery();
  const { at, setAt, days, setDays } = useAsOf();
  const graph = useGraph();
  const snap = useSnapshot(at);
  const tl = useTimeline(days);
  const preds = usePredictions();
  const [filter, setFilter] = useState<Filter>("all");
  const states = useMemo(() => new Map((snap.data?.nodes ?? []).map((n) => [n.id, n])), [snap.data]);
  const stations = (graph.data?.nodes ?? []).filter((n) => n.kind === "station");
  const byId = new Map((graph.data?.nodes ?? []).map((n) => [n.id, n]));
  const nameOf = (id: string) => nodeLabel(t, byId.get(id), id);
  const attention = stations.filter((s) => (states.get(s.id)?.condition ?? "unknown") !== "ok");
  const [search, setSearch] = useState("");
  const found = (filter === "attention" ? attention : stations).filter((s) => textMatches(search, `${s.label} ${s.sub}`));
  const { rows: shown, pager } = usePaged(found, `${filter}|${search}`, 24);

  return (
    <TwinPage title={t("stationsTitle")} description={t("stationsDescription")} toolbar={<TimeSlider timeline={tl.data} ids={stations.map((s) => s.id)} at={at} onAt={setAt} days={days} onDays={setDays} />}>
      {graph.isPending ? (
        <Loading label={t("loading")} />
      ) : graph.isError ? (
        <ErrorState error={graph.error} onRetry={() => graph.refetch()} />
      ) : (
        <>
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <SegmentedControl label={t("stationsFilter")} value={filter} onChange={setFilter} options={[{ value: "all", label: t("filterAll"), count: stations.length }, { value: "attention", label: t("filterAttention"), count: attention.length }]} />
            <ListFilter count={stations.length} value={search} onChange={setSearch} />
          </div>
          {found.length === 0 ? (
            <EmptyState title={t("stationsNone")} description={t("stationsNoneHint")} />
          ) : (
            <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
              {shown.map((s) => {
                const st = states.get(s.id);
                const c: Condition = st?.condition ?? "unknown";
                const row = tl.data?.nodes[s.id] ?? "";
                const open = (preds.data ?? []).filter((p) => p.node_id === s.id && p.state === "open");
                const m = st?.metrics;
                return (
                  <li key={s.id}>
                    <Link to={`${base}/stations/${encodeURIComponent(s.id)}${query}`} className="block h-full rounded-xl border border-line bg-surface p-4 shadow-card hover:border-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="font-mono text-base font-semibold text-fg">{s.label}</div>
                          <div className="truncate text-xs text-fg-muted">{s.sub}</div>
                        </div>
                        <ConditionBadge condition={c} />
                      </div>
                      <p className="mt-2 min-h-[1.25rem] truncate text-xs text-fg-muted">{(st?.reasons ?? []).map((r) => reasonText(t, r, nameOf)).join(" · ") || t("stationAllWell")}</p>
                      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-fg-muted">
                        <BatteryGlyph volts={m?.battery_v ?? null} state={m?.battery_v === null || m?.battery_v === undefined ? "unknown" : st?.reasons.some((r) => r.startsWith("battery")) ? "late" : "ok"} />
                        {m?.latency_s !== null && m?.latency_s !== undefined && <span>{t("cardLatency", { v: formatNumber(m.latency_s, { maximumFractionDigits: 1 }) })}</span>}
                        {m?.mass_max_pct !== null && m?.mass_max_pct !== undefined && <span>{t("cardMass", { v: formatNumber(m.mass_max_pct, { maximumFractionDigits: 0 }) })}</span>}
                      </div>
                      <svg role="img" aria-label={t("cardStrip", { days })} viewBox={`0 0 ${Math.max(1, row.length)} 8`} preserveAspectRatio="none" className="mt-3 block h-2 w-full rounded-sm">
                        {[...row].map((ch, i) => (
                          <rect key={i} x={i} y={0} width={1.02} height={8} fill={conditionColor(charCondition(ch))} opacity={ch === "o" ? 0.45 : 1} />
                        ))}
                      </svg>
                      {open.length > 0 && (
                        <p className="mt-2 inline-flex items-center gap-1.5 text-xs font-medium text-warn">
                          <CalendarClock aria-hidden className="size-3.5" />
                          {t("cardPredicted", { count: open.length })}
                        </p>
                      )}
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
          {found.length > 24 && <Pager page={pager.page} pageSize={pager.pageSize} total={pager.total} onPage={pager.onPage} noun={t("stationsTitle").toLowerCase()} />}
        </>
      )}
    </TwinPage>
  );
}
