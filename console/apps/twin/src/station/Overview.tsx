import { Link, useNavigate } from "react-router";
import { useDesiredState, useStationStatus } from "@openkaldera/sdk";
import type { NetworkDocument } from "@openkaldera/registry";
import { Badge, Card, CardHeader, EmptyState, PipelineStrip, Table, Td, Th } from "@openkaldera/ui";
import type { NodeState, Reported, TwinGraph } from "../api/schemas";
import { FRESH, conditionText, nodeLabel, useTT } from "../shared/condition";
import { useBase } from "../shared/links";

/** The data path from the station to the platform: its telemetry link, the post, the uplink, the office, the gateways. */
export function dataPath(g: TwinGraph, id: string): string[] {
  const path = [id];
  const next = (from: string) => {
    for (const role of ["telemetry", "uplink", "relay"] as const) {
      const e = g.edges.find((x) => x.from === from && x.role === role && !path.includes(x.to));
      if (e) return e.to;
    }
    return null;
  };
  let cur: string | null = id;
  while ((cur = next(cur))) path.push(cur);
  const gateways = g.edges.filter((e) => e.from === id && e.role === "gateway").map((e) => e.to);
  return [...path, ...gateways, ...(gateways.length ? ["platform"] : [])];
}

type Row = { label: string; desired: string; reported: string; drift: boolean };

function stateRows(t: ReturnType<typeof useTT>, desired: Reported | null, reported: Reported | null): Row[] {
  if (!desired && !reported) return [];
  const ch = (r: Reported | null) => (r ? [...r.channels].sort().join(", ") || "—" : "—");
  const iv = (r: Reported | null) => (r?.sample_interval_ms ? t("unitMs", { v: r.sample_interval_ms }) : "—");
  return [
    { label: t("dsConfig"), desired: desired ? `v${desired.config_version}` : "—", reported: reported ? `v${reported.config_version}` : "—", drift: !!desired && !!reported && desired.config_version !== reported.config_version },
    { label: t("dsInterval"), desired: iv(desired), reported: iv(reported), drift: !!desired && !!reported && desired.sample_interval_ms !== reported.sample_interval_ms },
    { label: t("dsChannels"), desired: ch(desired), reported: ch(reported), drift: !!desired && !!reported && ch(desired) !== ch(reported) },
    { label: t("dsAgent"), desired: desired?.agent_version || "—", reported: reported?.agent_version || "—", drift: !!desired?.agent_version && !!reported?.agent_version && desired.agent_version !== reported.agent_version },
  ];
}

/** Desired against reported: live from the device service, or the twin's record at the replayed time. */
export function DesiredReported({ id, state, asOf }: { id: string; state: NodeState | undefined; asOf: boolean }) {
  const t = useTT();
  const status = useStationStatus();
  const desiredQ = useDesiredState(asOf ? "" : id);
  const row = status.data?.stations.find((s) => s.station_id === id);
  let desired: Reported | null = null;
  let reported: Reported | null = null;
  if (asOf) {
    desired = state?.desired ?? null;
    reported = state?.reported ?? null;
  } else if (row && (row.status !== "never_seen" || row.agent_version)) {
    reported = { agent_version: row.agent_version, config_version: row.desired_version, sample_interval_ms: row.sample_interval_ms, channels: row.channels.map((c) => c.id) };
    const d = desiredQ.data;
    desired = d ? { agent_version: "", config_version: d.version, sample_interval_ms: d.sample_interval_ms, channels: d.channels.map((c) => c.id) } : null;
  }
  const rows = stateRows(t, desired, reported);
  const drift = rows.some((r) => r.drift);
  return (
    <Card className="min-w-0">
      <CardHeader title={t("dsTitle")} description={asOf ? t("dsAsOf") : t("dsLive")} actions={rows.length ? <Badge tone={drift ? "warn" : "ok"}>{drift ? t("dsDrift") : t("dsInSync")}</Badge> : undefined} />
      {rows.length === 0 ? (
        <EmptyState title={t("dsNoAgent")} description={t("dsNoAgentHint")} />
      ) : (
        <Table label={t("dsTitle")}>
          <thead>
            <tr>
              <Th>{t("dsSetting")}</Th>
              <Th>{t("dsDesired")}</Th>
              <Th>{t("dsReported")}</Th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.label} className={r.drift ? "bg-warn-soft" : undefined}>
                <Td>{r.label}</Td>
                <Td mono>{r.desired}</Td>
                <Td mono>
                  {r.reported}
                  {r.drift && <span className="ms-2 font-sans text-xs font-semibold text-warn">{t("dsDriftRow")}</span>}
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
    </Card>
  );
}

/** What the station is made of, from the registry: instruments, equipment, links and how its data is acquired. */
export function Structure({ doc, siteId, states, graph }: { doc: NetworkDocument | undefined; siteId: string; states: Map<string, NodeState>; graph: TwinGraph }) {
  const t = useTT();
  if (!doc) return null;
  const instruments = doc.instruments.filter((i) => i.site_id === siteId);
  const assets = doc.assets.filter((a) => a.site_id === siteId);
  const links = doc.links.filter((l) => l.from_site_id === siteId || l.to_site_id === siteId);
  const acq = doc.acquisitions.filter((a) => a.instrument_ids.some((i) => instruments.some((x) => x.id === i)));
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const empty = instruments.length + assets.length + links.length + acq.length === 0;
  return (
    <Card className="min-w-0">
      <CardHeader title={t("structureTitle")} description={t("structureDescription")} actions={<Link to={`/network/sites/${encodeURIComponent(siteId)}`} className="text-sm text-link hover:underline">{t("openInNetwork")}</Link>} />
      {empty ? (
        <EmptyState title={t("structureNone")} description={t("structureNoneHint")} />
      ) : (
        <div className="grid gap-4 p-4 md:grid-cols-2">
          {instruments.length > 0 && (
            <section>
              <h3 className="type-eyebrow mb-1.5">{t("structInstruments")}</h3>
              <ul className="flex flex-col gap-1 text-sm">
                {instruments.map((i) => <li key={i.id}><span className="font-medium text-fg">{i.model}</span> <span className="text-xs text-fg-muted">· {i.kind} · {i.serial}</span></li>)}
              </ul>
            </section>
          )}
          {assets.length > 0 && (
            <section>
              <h3 className="type-eyebrow mb-1.5">{t("structAssets")}</h3>
              <ul className="flex flex-col gap-1 text-sm">
                {assets.map((a) => <li key={a.id}><Link to={`/assets/${encodeURIComponent(a.id)}`} className="font-medium text-link hover:underline">{a.asset_tag || a.id}</Link> <span className="text-xs text-fg-muted">· {a.model} · {a.lifecycle}</span></li>)}
              </ul>
            </section>
          )}
          {links.length > 0 && (
            <section>
              <h3 className="type-eyebrow mb-1.5">{t("structLinks")}</h3>
              <ul className="flex flex-col gap-1 text-sm">
                {links.map((l) => {
                  const c = states.get(l.id)?.condition ?? "unknown";
                  return <li key={l.id}><span className="font-medium text-fg">{nodeLabel(t, byId.get(l.id), l.id)}</span> <span className="text-xs text-fg-muted">· {conditionText(t, c)}</span></li>;
                })}
              </ul>
            </section>
          )}
          {acq.length > 0 && (
            <section>
              <h3 className="type-eyebrow mb-1.5">{t("structAcquisition")}</h3>
              <ul className="flex flex-col gap-1 text-sm">
                {acq.map((a) => <li key={a.id}><span className="font-medium text-fg">{a.display_name}</span> <span className="text-xs text-fg-muted">· {a.method} · {a.protocol} · {a.state}</span></li>)}
              </ul>
            </section>
          )}
        </div>
      )}
    </Card>
  );
}

export function PathStrip({ graph, id, states }: { graph: TwinGraph; id: string; states: Map<string, NodeState> }) {
  const t = useTT();
  const base = useBase();
  const navigate = useNavigate();
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const stages = dataPath(graph, id).map((nid) => {
    const c = states.get(nid)?.condition ?? "unknown";
    const n = byId.get(nid);
    const href = `${base}?view=graph&node=${encodeURIComponent(nid)}`;
    return { id: nid, label: nodeLabel(t, n, nid), sublabel: conditionText(t, c), status: FRESH[c], href, onActivate: () => navigate(href) };
  });
  return <PipelineStrip label={t("pathLabel")} stages={stages} />;
}
