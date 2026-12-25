import { Link } from "react-router";
import { ExternalLink, FlaskConical, Layers, X } from "lucide-react";
import { formatNumber } from "@openkaldera/app-sdk";
import { buttonClass, IconButton, ProportionBar } from "@openkaldera/ui";
import type { NodeState, Timeline, TwinGraph } from "../api/schemas";
import { availability } from "../model/asof";
import { dependencyGroups, upstreamOf } from "../model/graph";
import { ConditionBadge, ConditionDot, conditionText, kindText, nodeLabel, reasonText, useTT, type TT } from "../shared/condition";
import { KIND_ICON } from "../shared/icons";
import { sourceHref, useBase } from "../shared/links";

const ROLE_KEY = { power: "rolePower", telemetry: "roleTelemetry", relay: "roleRelay", uplink: "roleUplink", gateway: "roleGateway", host: "roleHost", acquisition: "roleAcquisition", platform: "rolePlatform" } as const;

export function metricItems(t: TT, s: NodeState | undefined): { label: string; value: string }[] {
  const m = s?.metrics;
  if (!m) return [];
  const n = (v: number | null, d = 1) => (v === null ? null : formatNumber(v, { maximumFractionDigits: d }));
  const rows: [string, string | null][] = [
    [t("mBattery"), n(m.battery_v, 2) && t("unitV", { v: n(m.battery_v, 2)! })],
    [t("mTemperature"), n(m.temperature_c) && t("unitC", { v: n(m.temperature_c)! })],
    [t("mMass"), n(m.mass_max_pct) && t("unitPct", { v: n(m.mass_max_pct)! })],
    [t("mLatency"), n(m.latency_s) && t("unitS", { v: n(m.latency_s)! })],
    [t("mCompleteness"), n(m.completeness_pct) && t("unitPct", { v: n(m.completeness_pct)! })],
    [t("mRtt"), n(m.rtt_ms, 0) && t("unitMs", { v: n(m.rtt_ms, 0)! })],
    [t("mLoss"), n(m.loss_pct) && t("unitPct", { v: n(m.loss_pct)! })],
    [t("mStorage"), n(m.storage_pct) && t("unitPct", { v: n(m.storage_pct)! })],
    [t("mNoise"), n(m.noise_db) && t("unitDb", { v: n(m.noise_db)! })],
  ];
  return rows.filter((r): r is [string, string] => !!r[1]).map(([label, value]) => ({ label, value }));
}

/** The selected node: its condition and why, its numbers, what it needs and what needs it. */
export function NodePanel({ graph, id, state, states, timeline, onSelect, onClose, query }: { graph: TwinGraph; id: string; state: NodeState | undefined; states: Map<string, NodeState>; timeline: Timeline | undefined; onSelect: (id: string) => void; onClose: () => void; query: string }) {
  const t = useTT();
  const base = useBase();
  const node = graph.nodes.find((n) => n.id === id);
  if (!node) return null;
  const Icon = KIND_ICON[node.kind];
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const nameOf = (x: string) => nodeLabel(t, byId.get(x), x);
  const groups = dependencyGroups(graph).get(id) ?? new Map<string, string[]>();
  const needs = [...groups.entries()];
  const neededBy = graph.nodes.filter((n) => n.kind === "station" && n.id !== id && upstreamOf(graph, n.id).includes(id));
  const row = timeline?.nodes[id] ?? "";
  const avail = availability(row);
  const hours = (share: number) => Math.round((share * row.length * (timeline?.step_s ?? 3600)) / 3600);
  const href = sourceHref(node);
  const condition = state?.condition ?? "unknown";
  const metrics = metricItems(t, state);

  return (
    <aside aria-label={t("panelTitle", { name: nameOf(id) })} className="flex min-w-0 flex-col gap-4 rounded-xl border border-line bg-surface p-4 shadow-card">
      <div className="flex items-start gap-3">
        <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-surface-2"><Icon aria-hidden className="size-4.5 text-fg-muted" /></span>
        <div className="min-w-0 flex-1">
          <h2 className="type-heading break-words text-fg">{nameOf(id)}</h2>
          <p className="text-xs text-fg-muted">{[kindText(t, node.kind), node.kind === "station" ? node.sub : ""].filter(Boolean).join(" · ")}</p>
        </div>
        <IconButton icon={X} label={t("panelClose")} onClick={onClose} />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <ConditionBadge condition={condition} />
        {(state?.reasons ?? []).map((r) => (
          <span key={r} className="rounded-md bg-surface-2 px-2 py-0.5 text-xs text-fg">{reasonText(t, r, nameOf)}</span>
        ))}
      </div>
      {metrics.length > 0 && (
        <dl className="grid grid-cols-2 gap-x-4 gap-y-2">
          {metrics.map((m) => (
            <div key={m.label} className="min-w-0">
              <dt className="text-xs text-fg-muted">{m.label}</dt>
              <dd className="text-sm font-semibold tabular-nums text-fg">{m.value}</dd>
            </div>
          ))}
        </dl>
      )}
      {timeline && (
        <ProportionBar
          label={t("panelAvailability")}
          items={[
            { key: "ok", label: t("hoursIn", { condition: conditionText(t, "ok") }), count: hours(avail.ok), tone: "ok" },
            { key: "degraded", label: t("hoursIn", { condition: conditionText(t, "degraded") }), count: hours(avail.degraded), tone: "warn" },
            { key: "down", label: t("hoursIn", { condition: conditionText(t, "down") }), count: hours(avail.down), tone: "bad" },
          ]}
        />
      )}
      {needs.length > 0 && (
        <section>
          <h3 className="type-eyebrow mb-1.5">{t("panelNeeds")}</h3>
          <ul className="flex flex-col gap-1">
            {needs.map(([group, ids]) => (
              <li key={group} className="flex flex-wrap items-center gap-1.5 text-sm">
                <span className="w-24 shrink-0 text-xs text-fg-muted">{t(ROLE_KEY[graph.edges.find((e) => e.from === id && e.group === group)?.role ?? "relay"])}{ids.length > 1 ? ` ${t("panelAnyOf")}` : ""}</span>
                {ids.map((d) => (
                  <button key={d} type="button" onClick={() => onSelect(d)} className="inline-flex items-center gap-1.5 rounded-md border border-line px-1.5 py-0.5 text-xs hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-accent">
                    <ConditionDot condition={states.get(d)?.condition ?? "unknown"} />
                    {nameOf(d)}
                  </button>
                ))}
              </li>
            ))}
          </ul>
        </section>
      )}
      {node.kind !== "station" && (
        <section>
          <h3 className="type-eyebrow mb-1.5">{t("panelNeededBy", { count: neededBy.length })}</h3>
          {neededBy.length === 0 ? (
            <p className="text-xs text-fg-muted">{t("panelNeededByNone")}</p>
          ) : (
            <ul className="flex flex-wrap gap-1.5">
              {neededBy.map((s) => (
                <li key={s.id}>
                  <button type="button" onClick={() => onSelect(s.id)} className="inline-flex items-center gap-1.5 rounded-md border border-line px-1.5 py-0.5 text-xs hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-accent">
                    <ConditionDot condition={states.get(s.id)?.condition ?? "unknown"} />
                    {s.label}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
      <div className="flex flex-wrap gap-2 border-t border-line pt-3">
        {node.kind === "station" && (
          <Link to={`${base}/stations/${encodeURIComponent(node.id)}${query}`} className={buttonClass("primary", "sm")}>
            <Layers aria-hidden className="size-4" />
            {t("panelOpenTwin")}
          </Link>
        )}
        {node.kind !== "platform" && (
          <Link to={`${base}/impact?fail=${encodeURIComponent(node.id)}`} className={buttonClass("secondary", "sm")}>
            <FlaskConical aria-hidden className="size-4" />
            {t("panelSimulate")}
          </Link>
        )}
        {href && (
          <Link to={href} className={buttonClass("ghost", "sm")}>
            <ExternalLink aria-hidden className="size-4" />
            {t("panelOpenSource")}
          </Link>
        )}
      </div>
    </aside>
  );
}
