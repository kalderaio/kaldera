import { useEffect, useSyncExternalStore } from "react";
import { Clock, HardDrive, RadioTower, RotateCcw, Waves } from "lucide-react";
import { formatBytes, formatNumber, useT } from "@openkaldera/app-sdk";
import type { GatewayLink, GatewayReport } from "@openkaldera/sdk";
import { ageSeconds, Container, countStates, shortDuration, Sparkline, StatTile, StatusBadge, StatusGlyph, Table, Td, Th } from "@openkaldera/ui";
import { gatewaysMessages } from "../messages";
import { appendLinkSample, lossPercent, pendingRecovery, probeState, SEEDLINK, sortLinks, sourceState, streamStates, type LinkSample, type Poll, type SourceStatus } from "../model";
import { GatewayTopology, RateSparklines, sourceKindName } from "../shared";

export function OverviewTab({ r, now, polls }: { r: GatewayReport; now: number; polls: Poll[] }) {
  const t = useT(gatewaysMessages);
  const counts = countStates(streamStates(r, now).map((x) => x.state));
  return (
    <div className="flex flex-col gap-[var(--d-gap-l)]">
      <Container title={t("topology")} description={t("topologyDescription")}>
        <GatewayTopology reports={[r]} now={now} label={t("topology")} />
      </Container>
      <div className="grid grid-cols-2 gap-[var(--d-gap)] xl:grid-cols-4">
        <StatTile label={t("tileStreams")} value={formatNumber(r.status.streams.length)} hint={t("tileStreamsHint", { fresh: counts.ok, late: counts.late, stale: counts.stopped })} tone={counts.stopped ? "bad" : counts.late ? "warn" : undefined} icon={Waves} />
        <StatTile label={t("tileBacklog")} value={formatBytes(r.status.buffer_pending_bytes)} hint={t("tileBacklogHint")} icon={HardDrive} />
        <StatTile label={t("tileRecovery")} value={formatNumber(pendingRecovery(r))} hint={t("tileRecoveryHint")} icon={RotateCcw} />
        <StatTile label={t("tileReport")} value={t("reportAge", { time: shortDuration(ageSeconds(r.received_at, now) ?? 0) })} hint={t("tileReportHint")} icon={Clock} />
      </div>
      <SourcesPanel r={r} now={now} />
      {r.status.links.length > 0 && <LinksPanel r={r} now={now} />}
      <Container title={t("rates")} description={t("ratesDescription")}>
        <RateSparklines polls={polls} />
      </Container>
    </div>
  );
}

/** Each source the gateway reads and its health; SeedLink sources list their stations below. */
function SourcesPanel({ r, now }: { r: GatewayReport; now: number }) {
  const t = useT(gatewaysMessages);
  const sources = r.status.sources;
  const ago = (iso: string | null) => (iso ? t("reportAge", { time: shortDuration(ageSeconds(iso, now) ?? 0) }) : "—");
  const withStations = sources.filter((s) => s.kind === SEEDLINK && s.stations.length > 0);
  const details = (s: SourceStatus) => {
    if (s.kind === SEEDLINK) return s.server ? t("detailServer", { server: s.server }) : "—";
    const parts = [
      s.name ? t("detailName", { name: s.name }) : null,
      s.last_seq !== null ? t("detailLastSeq", { seq: formatNumber(s.last_seq, { useGrouping: false }) }) : null,
      s.pending_recovery > 0 ? t("detailRecovery", { count: s.pending_recovery }) : null,
    ];
    return parts.filter(Boolean).join(" · ") || "—";
  };
  return (
    <Container title={t("sourcesTitle")} description={t("sourcesDescription")} flush>
      {sources.length === 0 ? (
        <p className="p-[var(--d-pad)] text-sm text-fg-muted">{t("noSources")}</p>
      ) : (
        <Table label={t("sourcesTitle")}>
          <thead>
            <tr>
              <Th>{t("colSource")}</Th>
              <Th>{t("colAddr")}</Th>
              <Th>{t("colConnection")}</Th>
              <Th>{t("colLastPacket")}</Th>
              <Th align="right">{t("colLag")}</Th>
              <Th align="right">{t("colPackets")}</Th>
              <Th align="right">{t("colGaps")}</Th>
              <Th align="right">{t("colLost")}</Th>
              <Th>{t("colDetails")}</Th>
            </tr>
          </thead>
          <tbody>
            {sources.map((s) => (
              <tr key={s.id}>
                <Td>
                  <span className="font-mono font-medium text-fg">{s.id}</span> <span className="text-xs text-fg-muted">{sourceKindName(s.kind, t)}</span>
                </Td>
                <Td mono>{s.addr}</Td>
                <Td>
                  <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-0.5" title={s.message || undefined}>
                    <StatusBadge status={sourceState(r, s, now)}>{s.connected ? t("connected") : t("sourceDisconnected")}</StatusBadge>
                    {s.since && <span className="text-xs text-fg-muted">{t("connectedFor", { time: shortDuration(ageSeconds(s.since, now) ?? 0) })}</span>}
                  </span>
                </Td>
                <Td>
                  <span title={s.last_packet ?? undefined}>{ago(s.last_packet)}</span>
                </Td>
                <Td align="right">{s.last_packet ? t("unitSeconds", { value: formatNumber(s.lag_seconds, { maximumFractionDigits: 1 }) }) : "—"}</Td>
                <Td align="right">{formatNumber(s.packets)}</Td>
                <Td align="right">{formatNumber(s.gaps)}</Td>
                <Td align="right">{formatNumber(s.lost)}</Td>
                <Td truncate className="text-xs text-fg-muted">{details(s)}</Td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
      {withStations.length > 0 && (
        <div className="grid gap-[var(--d-gap)] border-t border-line p-[min(1rem,var(--d-pad))] lg:grid-cols-2">
          {withStations.map((s) => (
            <Table key={s.id} label={t("stationsOf", { source: s.id })}>
              <thead>
                <tr>
                  <Th>{t("colStation")}</Th>
                  <Th>{t("state")}</Th>
                  <Th align="right">{t("colSeq")}</Th>
                  <Th>{t("colLastPacket")}</Th>
                </tr>
              </thead>
              <tbody>
                {s.stations.map((st) => (
                  <tr key={st.station}>
                    <Td mono>{st.station}</Td>
                    <Td>
                      <StatusBadge status={st.refused ? "stopped" : st.last_packet ? "ok" : "unknown"}>{st.refused ? t("stationRefused") : st.last_packet ? t("stationAccepted") : t("stationWaiting")}</StatusBadge>
                    </Td>
                    <Td align="right">{st.seq === null ? "—" : formatNumber(st.seq, { useGrouping: false })}</Td>
                    <Td>
                      <span title={st.last_packet ?? undefined}>{ago(st.last_packet)}</span>
                    </Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          ))}
        </div>
      )}
    </Container>
  );
}

// RTT per link while the page is open (there is no history API for probes).
const linkHistory = new Map<string, LinkSample[]>();
let linkVersion = 0;
const linkListeners = new Set<() => void>();
const subscribeLinks = (l: () => void) => {
  linkListeners.add(l);
  return () => linkListeners.delete(l);
};

function useLinkHistory(r: GatewayReport): LinkSample[] {
  useEffect(() => {
    const before = linkHistory.get(r.id) ?? [];
    const after = appendLinkSample(before, { at: Date.parse(r.received_at), rtt: Object.fromEntries(r.status.links.map((l) => [l.link_id, l.up ? l.rtt_ms : null])) });
    if (after !== before) {
      linkHistory.set(r.id, after);
      linkVersion++;
      for (const l of linkListeners) l();
    }
  }, [r]);
  useSyncExternalStore(subscribeLinks, () => linkVersion);
  return linkHistory.get(r.id) ?? [];
}

/** The radio links the gateway probes: up or down and since when, RTT with its trend, loss, signal. */
function LinksPanel({ r, now }: { r: GatewayReport; now: number }) {
  const t = useT(gatewaysMessages);
  const hist = useLinkHistory(r);
  const links = sortLinks(r.status.links);
  const num = (v: number | null, digits = 0) => (v === null ? "—" : formatNumber(v, { maximumFractionDigits: digits }));
  return (
    <Container title={t("linksTitle")} description={t("linksDescription")}>
      <ul className="grid gap-[var(--d-gap-s)] md:grid-cols-2 2xl:grid-cols-3">
        {links.map((l) => (
          <li key={l.link_id}>
            <LinkCard link={l} now={now} rtt={hist.map((h) => h.rtt[l.link_id] ?? null)} num={num} />
          </li>
        ))}
      </ul>
    </Container>
  );
}

function LinkCard({ link: l, now, rtt, num }: { link: GatewayLink; now: number; rtt: (number | null)[]; num: (v: number | null, d?: number) => string }) {
  const t = useT(gatewaysMessages);
  const state = probeState(l);
  const since = l.since ? shortDuration(ageSeconds(l.since, now) ?? 0) : null;
  const loss = lossPercent(l.loss);
  return (
    <article aria-labelledby={`link-${l.link_id}`} className={`flex h-full flex-col gap-2 rounded-lg border-2 p-[min(0.75rem,var(--d-pad))] ${state === "stopped" ? "border-bad" : "border-line"}`}>
      <header className="flex flex-wrap items-center gap-2">
        <RadioTower aria-hidden className="size-4 text-fg-muted" />
        <h3 id={`link-${l.link_id}`} className="font-mono text-sm font-semibold text-fg">{l.link_id}</h3>
        <span className="ms-auto">
          <StatusBadge status={state}>{l.up ? t("linkUp") : t("linkDown")}</StatusBadge>
        </span>
      </header>
      <p className="text-xs text-fg-muted">
        {l.target ? t("linkTarget", { target: l.target }) : null}
        {l.target && since ? " · " : null}
        {since ? (l.up ? t("linkUpSince", { time: since }) : t("linkDownSince", { time: since })) : null}
      </p>
      <dl className="grid grid-cols-2 gap-x-[var(--d-gap)] gap-y-1 text-xs sm:grid-cols-4">
        <div>
          <dt className="text-fg-muted">{t("linkRtt")}</dt>
          <dd className="font-medium tabular-nums text-fg">{l.up && l.rtt_ms !== null ? t("unitMs", { value: num(l.rtt_ms, 1) }) : "—"}</dd>
        </div>
        <div>
          <dt className="text-fg-muted">{t("linkLoss")}</dt>
          <dd className="font-medium tabular-nums text-fg">{loss === null ? "—" : `${num(loss, 1)}%`}</dd>
        </div>
        <div>
          <dt className="text-fg-muted">{t("linkRssi")}</dt>
          <dd className="font-medium tabular-nums text-fg">{l.signal?.rssi_dbm != null ? t("unitDbm", { value: num(l.signal.rssi_dbm) }) : "—"}</dd>
        </div>
        <div>
          <dt className="text-fg-muted">{t("linkSnr")}</dt>
          <dd className="font-medium tabular-nums text-fg">{l.signal?.snr_db != null ? t("unitDb", { value: num(l.signal.snr_db, 1) }) : "—"}</dd>
        </div>
      </dl>
      {rtt.filter((v) => v !== null).length > 1 ? (
        <Sparkline values={rtt} label={t("linkRttTrend", { link: l.link_id })} width={260} height={28} tone={state === "stopped" ? "bad" : "accent"} formatValue={(v) => t("unitMs", { value: num(v, 1) })} />
      ) : (
        <p className="flex items-center gap-1.5 text-xs text-fg-muted">
          <StatusGlyph status="unknown" size={10} />
          {t("linkRttCollecting")}
        </p>
      )}
    </article>
  );
}
