/** What the setup page writes, and how it reads progress back from what exists: nothing about setup itself is stored. */
import type { GatewayReport, PlatformSettings } from "@openkaldera/sdk";
import type { Gateway, GatewaySourceInput, GatewayStreamInput, InventoryStation, InventoryStream, NetworkDocument } from "@openkaldera/registry";
import type { VolcanoDoc } from "../api/volcanoSettings";

export const STEPS = ["observatory", "volcano", "station", "source", "data"] as const;
export type Step = (typeof STEPS)[number];

export type SourceKind = "seedlink" | "scream";
export const DEFAULT_PORT: Record<SourceKind, number> = { seedlink: 18000, scream: 1567 };

export const sidOf = (net: string, sta: string, loc: string, cha: string) => `FDSN:${net}_${sta}_${loc}_${cha.split("").join("_")}`;

// ---- station ----------------------------------------------------------------------------------------

export type StationForm = {
  network: string;
  code: string;
  name: string;
  lat: string;
  lon: string;
  elevation: string;
  location: string;
  channels: string;
  rate: string;
  gain: string;
  since: string;
};

/** A number typed with a point or a comma; NaN when empty or not a number. */
export const parseNumber = (s: string) => (s.trim() === "" ? NaN : Number(s.trim().replace(",", ".")));
export const channelList = (s: string) => [...new Set(s.toUpperCase().split(/[\s,]+/).filter(Boolean))];

export type PositionProblem = "badLat" | "badLon" | "badElevation";
export function positionProblems(p: { lat: string; lon: string; elevation: string }): Partial<Record<"lat" | "lon" | "elevation", PositionProblem>> {
  const within = (s: string, lo: number, hi: number) => parseNumber(s) >= lo && parseNumber(s) <= hi;
  return {
    ...(within(p.lat, -90, 90) ? {} : { lat: "badLat" as const }),
    ...(within(p.lon, -180, 180) ? {} : { lon: "badLon" as const }),
    ...(within(p.elevation, -500, 9000) ? {} : { elevation: "badElevation" as const }),
  };
}

export type StationProblem = PositionProblem | "badNetwork" | "badStation" | "needName" | "badLocation" | "badChannels" | "needVertical" | "badRate" | "badGain" | "badSince";
export function stationProblems(f: StationForm): Partial<Record<keyof StationForm, StationProblem>> {
  const out: Partial<Record<keyof StationForm, StationProblem>> = positionProblems(f);
  if (!/^[A-Z0-9]{1,2}$/.test(f.network)) out.network = "badNetwork";
  if (!/^[A-Z0-9]{1,5}$/.test(f.code)) out.code = "badStation";
  if (!f.name.trim()) out.name = "needName";
  if (!/^[A-Z0-9]{0,2}$/.test(f.location)) out.location = "badLocation";
  const cha = channelList(f.channels);
  if (cha.length === 0 || cha.some((c) => !/^[A-Z0-9]{3}$/.test(c))) out.channels = "badChannels";
  else if (!cha.some((c) => c.endsWith("Z"))) out.channels = "needVertical";
  const rate = parseNumber(f.rate);
  if (!(rate > 0 && rate <= 5000)) out.rate = "badRate";
  if (f.gain.trim() && !(parseNumber(f.gain) > 0)) out.gain = "badGain";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(f.since)) out.since = "badSince";
  return out;
}

const ORIENTATION: Record<string, [azimuth: number, dip: number]> = { Z: [0, -90], N: [0, 0], E: [90, 0], "1": [0, 0], "2": [90, 0] };

/** The station as the stream inventory records it: its channels, and the RSAM stream its vertical gives. */
export function inventoryStation(f: StationForm): InventoryStation {
  const start = `${f.since}T00:00:00Z`;
  const gain = parseNumber(f.gain);
  const channels = channelList(f.channels);
  const streams: InventoryStream[] = channels.map((channel) => {
    const [azimuth_deg, dip_deg] = ORIENTATION[channel[2]!] ?? [0, 0];
    return {
      sid: sidOf(f.network, f.code, f.location, channel),
      kind: "waveform",
      location: f.location,
      channel,
      sample_rate: parseNumber(f.rate),
      azimuth_deg,
      dip_deg,
      depth_m: 0,
      ...(gain > 0 ? { gain, gain_frequency: 1, gain_unit: "M/S" } : {}),
      start,
    };
  });
  const vertical = channels.find((c) => c.endsWith("Z"));
  streams.push({
    sid: sidOf(f.network, f.code, "RS", "UXZ"),
    kind: "scalar",
    location: "RS",
    channel: "UXZ",
    sample_rate: 1 / 60,
    azimuth_deg: 0,
    dip_deg: -90,
    depth_m: 0,
    gain_unit: "COUNTS",
    sensor: `RSAM (1-minute mean absolute amplitude of ${vertical}, derived)`,
    start,
  });
  return { code: f.code, name: f.name.trim(), latitude: parseNumber(f.lat), longitude: parseNumber(f.lon), elevation_m: parseNumber(f.elevation), start, restricted: false, streams };
}

// ---- gateway ----------------------------------------------------------------------------------------

export const isGatewayId = (s: string) => /^[a-z0-9][a-z0-9-]{0,63}$/.test(s);
/** A cluster accepts devices named gw-* by certificate only. */
export const usesCertificate = (gatewayId: string) => gatewayId.startsWith("gw-");
/** host:port; a missing port is the kind's usual one, and "" means the address is not valid. */
export function serverAddress(s: string, kind: SourceKind): string {
  const m = /^([A-Za-z0-9][A-Za-z0-9.-]*|\[[0-9A-Fa-f:]+\])(?::(\d{1,5}))?$/.exec(s.trim());
  if (!m) return "";
  const port = m[2] ? Number(m[2]) : DEFAULT_PORT[kind];
  return port >= 1 && port <= 65535 ? `${m[1]}:${port}` : "";
}

type Source = Gateway["sources"][number];
const serverStation = (x: { network?: string | null; station?: string | null }) => `${x.network}_${x.station}`;

/** The source without these streams, and without the stations it asked for only because of them; null when nothing is left. */
export function withoutStreams(source: Source, sids: string[]): GatewaySourceInput | null {
  const gone = new Set(sids);
  const streams = source.streams.filter((s) => !gone.has(s.sid)) as GatewayStreamInput[];
  if (streams.length === 0) return null;
  const kind = source.kind as SourceKind;
  if (kind === "scream") return { kind, streams };
  const used = new Set(streams.map(serverStation));
  const dropped = new Set(source.streams.map(serverStation).filter((k) => !used.has(k)));
  const old = source.seedlink;
  return { kind, streams, seedlink: { ...(old?.select?.length ? { select: old.select } : {}), ...(old?.begin ? { begin: old.begin } : {}), stations: (old?.stations ?? []).filter((k) => !dropped.has(k)) } };
}

/** The source with this station's streams added: the write replaces the whole source, so the others are kept. */
export function mergedSource(existing: Source | undefined, kind: SourceKind, streams: GatewayStreamInput[], sids: string[]): GatewaySourceInput {
  const kept = existing ? withoutStreams(existing, sids) : null;
  const all = { kind, streams: [...(kept?.streams ?? []), ...streams] };
  if (kind === "scream") return all;
  return { ...all, seedlink: { ...kept?.seedlink, stations: [...new Set([...(kept?.seedlink?.stations ?? []), ...streams.map(serverStation)])] } };
}

/** The gateway and source that carry any of these streams. */
export function carrierOf(doc: NetworkDocument | undefined, sids: string[]): { gateway: Gateway; source: Gateway["sources"][number] } | null {
  const want = new Set(sids);
  for (const gateway of doc?.gateways ?? []) for (const source of gateway.sources) if (source.streams.some((s) => want.has(s.sid))) return { gateway, source };
  return null;
}

/** The part of the gateway's id that names its files and its systemd instance: gw-1 and gateway-1 give 1. */
export const instanceOf = (gatewayId: string) => gatewayId.replace(/^(gateway|gw)-(?=.)/, "");

/** Where devices reach the platform, from the console's own name (console.example.org), or null when it does not tell. */
export function deviceUrls(consoleHost: string): { ingest: string; device: string } | null {
  const m = /^console\.(.+)$/.exec(consoleHost);
  return m ? { ingest: `https://ingest.${m[1]}`, device: `https://device.${m[1]}` } : null;
}

/** Paths and commands of a gateway's installation; the names are those of deploy/systemd and scripts/pki. */
export function gatewayInstall(gatewayId: string, host: string) {
  const instance = instanceOf(gatewayId);
  return {
    config: `/etc/kaldera/gateway-${instance}.json`,
    env: `/etc/kaldera/gateway-${instance}.env`,
    exportCertificate: `scripts/pki/export-device-cert.sh ${gatewayId} ${host}`,
    start: `systemctl enable --now kaldera-gateway@${instance}`,
  };
}

export function gatewayFile(a: { id: string; sources: { id: string; kind: string; addr: string }[]; ingest: string; device: string }): string {
  return JSON.stringify(
    { gateway_id: a.id, sources: a.sources, data_dir: `/var/lib/kaldera/gateway-${instanceOf(a.id)}`, ingest_url: a.ingest, fleet_url: a.device, status_addr: "127.0.0.1:8092" },
    null,
    2,
  );
}

// ---- connection check -------------------------------------------------------------------------------

export type CheckState = "ok" | "bad" | "wait";
export type CheckName = "gateway" | "config" | "server" | "packets" | "platform";
export type CheckReason =
  | "gatewayOk" | "gatewayNever" | "gatewaySilent"
  | "configOk" | "configWait" | "configNoSource" | "configRefused"
  | "serverOk" | "serverWait" | "serverRefusedPort" | "serverTimeout" | "serverNoHost" | "serverUnreachable" | "serverNoStation" | "serverOther"
  | "packetsOk" | "packetsWait" | "packetsUnmapped"
  | "platformOk" | "platformWait" | "platformSignIn" | "platformUnknownStream" | "platformOther";
export type Check = { name: CheckName; state: CheckState; reason: CheckReason; detail?: string };

function serverReason(message: string): CheckReason {
  const m = message.toLowerCase();
  if (/connection refused|actively refused/.test(m)) return "serverRefusedPort";
  if (/no such host|name resolution|server misbehaving/.test(m)) return "serverNoHost";
  if (/no route to host|network is unreachable/.test(m)) return "serverUnreachable";
  if (/timeout|timed out|deadline exceeded/.test(m)) return "serverTimeout";
  if (/names no station/.test(m)) return "serverWait";
  if (/refused/.test(m)) return "serverNoStation";
  return "serverOther";
}

/**
 * The path from the data server to the platform, hop by hop, from what the gateway reports. Checks after the first
 * that fails or waits are left out: they would only repeat it. The last is judged by what ingest received.
 */
export function connectionChecks(report: GatewayReport | undefined, sourceId: string, sids: string[], arrived: boolean): Check[] {
  if (!report) return [{ name: "gateway", state: "wait", reason: "gatewayNever" }];
  if (!report.online) return [{ name: "gateway", state: "bad", reason: "gatewaySilent" }];
  const out: Check[] = [{ name: "gateway", state: "ok", reason: "gatewayOk" }];
  const status = report.status;
  const condition = (type: string) => status.conditions.find((c) => c.type === type);
  const source = status.sources.find((s) => s.id === sourceId);
  const applied = condition("DesiredStateApplied");
  if (!source) return [...out, { name: "config", state: "bad", reason: "configNoSource", detail: sourceId }];
  if (applied && !applied.status && applied.reason === "Refused") return [...out, { name: "config", state: "bad", reason: "configRefused", detail: applied.message }];
  const waiting = applied && !applied.status && ["Starting", "NotRegistered"].includes(applied.reason);
  if (waiting || (report.desired_version && status.desired_version !== report.desired_version)) return [...out, { name: "config", state: "wait", reason: "configWait" }];
  out.push({ name: "config", state: "ok", reason: "configOk" });
  if (!source.connected) {
    const reason = source.message ? serverReason(source.message) : "serverWait";
    return [...out, { name: "server", state: reason === "serverWait" ? "wait" : "bad", reason, detail: source.message || undefined }];
  }
  const refused = source.stations.filter((s) => s.refused).map((s) => s.station);
  if (refused.length > 0 && !source.stations.some((s) => s.last_packet)) return [...out, { name: "server", state: "bad", reason: "serverNoStation", detail: refused.join(", ") }];
  out.push({ name: "server", state: "ok", reason: "serverOk" });
  const mine = new Set(sids);
  if (!status.streams.some((s) => mine.has(s.sid))) {
    const other = status.unmapped.filter((u) => !u.source || u.source === sourceId);
    if (other.length === 0) return [...out, { name: "packets", state: "wait", reason: "packetsWait" }];
    const names = other.slice(0, 6).map((u) => (u.system_id ? `${u.system_id}/${u.stream_id}` : [u.network, u.station, u.location || "--", u.channel].join(".")));
    return [...out, { name: "packets", state: "bad", reason: "packetsUnmapped", detail: names.join(", ") }];
  }
  out.push({ name: "packets", state: "ok", reason: "packetsOk" });
  const uplink = condition("PlatformReachable");
  if (arrived) return [...out, { name: "platform", state: "ok", reason: "platformOk" }];
  if (uplink && !uplink.status) {
    const reason: CheckReason = /\b(401|403)\b|forbidden|unauthori[sz]ed/i.test(uplink.message) ? "platformSignIn" : /unknown stream/i.test(uplink.message) ? "platformUnknownStream" : "platformOther";
    return [...out, { name: "platform", state: "bad", reason, detail: uplink.message || undefined }];
  }
  return [...out, { name: "platform", state: "wait", reason: "platformWait" }];
}

// ---- monitoring -------------------------------------------------------------------------------------

/** Fewer stations than this and the detector counts one station's local noise as events. */
export const DETECTOR_STATIONS = 3;

export function withMonitoring(doc: VolcanoDoc, added: string[], vertical: string, on: { rsam: boolean; detector: boolean }): VolcanoDoc {
  const stations = [...new Set([...(doc.stations ?? []), ...added])];
  return {
    ...doc,
    stations,
    rsam: { input_channel: vertical, ...doc.rsam, enabled: on.rsam },
    // Left unwritten until it is first turned on, so that min_stations fits the network of that day.
    ...(on.detector || doc.detector ? { detector: { channel: vertical, min_stations: Math.min(DETECTOR_STATIONS, stations.length), ...doc.detector, enabled: on.detector } } : {}),
  };
}

// ---- progress ---------------------------------------------------------------------------------------

type InventoryNetwork = { code: string; stations: { code: string; streams: { sid: string; kind: string; channel: string; sample_rate: number }[] }[] };
export type SetupStation = { network: string; code: string; sids: string[]; vertical: { sid: string; channel: string } };

/** The volcano's stations with a vertical waveform channel in the stream inventory. */
export function setupStations(doc: NetworkDocument | undefined, networks: InventoryNetwork[] | undefined, volcano: string | null): SetupStation[] {
  if (!doc || !volcano) return [];
  const out: SetupStation[] = [];
  const here = new Set(doc.sites.filter((s) => s.kind === "station" && s.monitors.includes(volcano)).map((s) => s.code));
  for (const n of networks ?? [])
    for (const s of n.stations) {
      if (!here.has(s.code)) continue;
      const waves = s.streams.filter((x) => x.kind === "waveform");
      const vertical = waves.find((x) => x.channel.endsWith("Z"));
      if (vertical) out.push({ network: n.code, code: s.code, sids: waves.map((x) => x.sid), vertical: { sid: vertical.sid, channel: vertical.channel } });
    }
  return out;
}

export function progress(a: { settings: PlatformSettings | undefined; volcano: string | null; doc: VolcanoDoc | undefined; stations: number; arrived: boolean }): Record<Step, boolean> {
  return {
    observatory: !!a.settings?.observatory.name.trim(),
    volcano: !!a.volcano && !!a.doc,
    station: a.stations > 0,
    source: a.stations > 0 && a.arrived,
    data: a.arrived && (!!a.doc?.rsam?.enabled || !!a.doc?.detector?.enabled),
  };
}
