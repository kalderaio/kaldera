/**
 * Choosing channels from a large inventory: codes, search, filters, tri-state station selection with a cap, quick
 * picks, the URL form of a selection, and saved views.
 *
 * SEED channel codes are three letters: band (H = 100 Hz broadband, E, B, S, L …), instrument (H high-gain
 * seismometer, L low-gain, N accelerometer, G gravimeter, and many non-seismic ones) and component (Z, N, E,
 * or 1, 2, 3 …). See the SEED manual, appendix A.
 */
import type { StreamInfo } from "./waveforms";

/** Instrument codes of seismic sensors. Everything else (derived, diagnostic, canary) is "other". */
export const SEISMIC_INSTRUMENTS = new Set(["H", "L", "N", "G"]);

export type Component = "Z" | "N" | "E" | "other";
export type InstrumentGroup = "seismic" | "other";

export type Channel = StreamInfo & {
  /** NET.STA.LOC.CHA, the compact code used in URLs. */
  code: string;
  /** NET.STA */
  stationKey: string;
  band: string;
  instrument: string;
  component: Component;
  group: InstrumentGroup;
};

export function channelCode(s: Pick<StreamInfo, "network" | "station" | "location" | "channel">): string {
  return `${s.network}.${s.station}.${s.location}.${s.channel}`;
}

export function toChannel(s: StreamInfo): Channel {
  const cha = s.channel.length === 3 ? s.channel : "";
  const comp = cha[2] ?? "";
  return {
    ...s,
    code: channelCode(s),
    stationKey: `${s.network}.${s.station}`,
    band: cha[0] ?? "",
    instrument: cha[1] ?? "",
    component: comp === "Z" || comp === "N" || comp === "E" ? comp : "other",
    group: SEISMIC_INSTRUMENTS.has(cha[1] ?? "") ? "seismic" : "other",
  };
}

/** Short label for a chip: "ST01 HHZ", with the location when there is one ("ST01 10.HHZ"). */
export function shortLabel(c: Pick<Channel, "station" | "location" | "channel">): string {
  return `${c.station} ${c.location ? `${c.location}.` : ""}${c.channel}`;
}

// ---- filters and search ------------------------------------------------------------------------------

export type ChannelFilter = {
  query: string;
  /** Empty set: any. */
  components: Set<Component>;
  bands: Set<string>;
  groups: Set<InstrumentGroup>;
  /** When set, only streams in it. */
  online: Set<string> | null;
};

export const DEFAULT_FILTER: ChannelFilter = { query: "", components: new Set(), bands: new Set(), groups: new Set(["seismic"]), online: null };

/**
 * Search terms are separated by spaces and must all match (so "st01 hhz" finds ST01's vertical). A term
 * matches the station code, the site name, the channel code, the NET.STA.LOC.CHA code or the SID, ignoring
 * case.
 */
export function matchesQuery(c: Channel, query: string, siteName = ""): boolean {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (terms.length === 0) return true;
  const hay = [c.station, siteName, c.channel, c.code, c.sid, c.stationKey].join(" ").toLowerCase();
  return terms.every((term) => hay.includes(term));
}

export function filterChannels(list: Channel[], f: ChannelFilter, sites: Map<string, string> = new Map()): Channel[] {
  return list.filter(
    (c) =>
      (f.components.size === 0 || f.components.has(c.component)) &&
      (f.bands.size === 0 || f.bands.has(c.band)) &&
      (f.groups.size === 0 || f.groups.has(c.group)) &&
      (f.online === null || f.online.has(c.sid)) &&
      matchesQuery(c, f.query, sites.get(c.stationKey) ?? ""),
  );
}

/** Band codes present in the inventory, in SEED order of decreasing rate where known. */
export function bandsOf(list: Channel[]): string[] {
  const order = "FGDCESHBMLVURPTQA";
  return [...new Set(list.map((c) => c.band).filter(Boolean))].sort((a, b) => {
    const ia = order.indexOf(a);
    const ib = order.indexOf(b);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.localeCompare(b);
  });
}

export type StationGroup = { key: string; network: string; station: string; channels: Channel[] };

export function groupByStation(list: Channel[]): StationGroup[] {
  const m = new Map<string, StationGroup>();
  for (const c of list) {
    let g = m.get(c.stationKey);
    if (!g) {
      g = { key: c.stationKey, network: c.network, station: c.station, channels: [] };
      m.set(c.stationKey, g);
    }
    g.channels.push(c);
  }
  const rank = (c: Channel) => `${c.location}.${c.band}${c.instrument}.${"ZNE".indexOf(c.component[0]!) < 0 ? 9 : "ZNE".indexOf(c.component[0]!)}${c.channel}`;
  for (const g of m.values()) g.channels.sort((a, b) => rank(a).localeCompare(rank(b)));
  return [...m.values()].sort((a, b) => a.key.localeCompare(b.key));
}

// ---- selection with a cap ----------------------------------------------------------------------------

export type TriState = "all" | "some" | "none";

export function stationState(channels: Channel[], selected: readonly string[]): TriState {
  const set = new Set(selected);
  const n = channels.filter((c) => set.has(c.sid)).length;
  return n === 0 ? "none" : n === channels.length ? "all" : "some";
}

export type SelectionChange = { selected: string[]; added: number; refused: number };

/** Adds SIDs in order, skipping ones already selected, until the cap. `refused` counts what did not fit. */
export function addAll(selected: readonly string[], sids: readonly string[], cap: number): SelectionChange {
  const out = [...selected];
  const have = new Set(out);
  let added = 0;
  let refused = 0;
  for (const s of sids) {
    if (have.has(s)) continue;
    if (out.length >= cap) {
      refused++;
      continue;
    }
    out.push(s);
    have.add(s);
    added++;
  }
  return { selected: out, added, refused };
}

export function removeAll(selected: readonly string[], sids: readonly string[]): string[] {
  const drop = new Set(sids);
  return selected.filter((s) => !drop.has(s));
}

/** The station checkbox: all selected → clear them; otherwise add the rest (up to the cap). */
export function toggleStation(selected: readonly string[], channels: Channel[], cap: number): SelectionChange {
  const sids = channels.map((c) => c.sid);
  if (stationState(channels, selected) === "all") return { selected: removeAll(selected, sids), added: 0, refused: 0 };
  return addAll(selected, sids, cap);
}

/** "All vertical": the Z components of the channels shown. */
export function verticals(list: Channel[]): string[] {
  return list.filter((c) => c.component === "Z").map((c) => c.sid);
}

/**
 * "3 components of this station": the Z, N and E of one seismic sensor. When a station has several (a
 * broadband and an accelerometer, or two locations), the most complete set wins, then the highest rate.
 */
export function threeComponents(channels: Channel[]): string[] {
  const sets = new Map<string, Channel[]>();
  for (const c of channels) {
    if (c.group !== "seismic" || c.component === "other") continue;
    const k = `${c.location}.${c.band}${c.instrument}`;
    sets.set(k, [...(sets.get(k) ?? []), c]);
  }
  const best = [...sets.values()].sort((a, b) => b.length - a.length || (b[0]!.sample_rate ?? 0) - (a[0]!.sample_rate ?? 0))[0] ?? [];
  return [...best].sort((a, b) => "ZNE".indexOf(a.component) - "ZNE".indexOf(b.component)).map((c) => c.sid);
}

export type SortOrder = "selected" | "station";

export function sortSelection(selected: readonly string[], byCode: Map<string, Channel>, order: SortOrder): string[] {
  if (order === "selected") return [...selected];
  const key = (sid: string) => {
    const c = byCode.get(sid);
    return c ? `${c.stationKey}|${c.location}|${c.band}${c.instrument}|${"ZNE".indexOf(c.component) < 0 ? 9 : "ZNE".indexOf(c.component)}` : sid;
  };
  return [...selected].sort((a, b) => key(a).localeCompare(key(b)));
}

// ---- URL ---------------------------------------------------------------------------------------------

/**
 * The selection in the URL, kept short: `ch=XX.ST01.00.HHZ,XX.ST02.00.HHZ`. Older links with repeated
 * `sid=FDSN:…` parameters still open. Unknown codes are dropped. `ch=` (empty) means "nothing selected",
 * which differs from no parameter at all (the default selection).
 */
export function decodeSelection(params: URLSearchParams, channels: Channel[]): { sids: string[]; explicit: boolean } {
  const byCode = new Map(channels.map((c) => [c.code, c.sid]));
  const known = new Set(channels.map((c) => c.sid));
  const out: string[] = [];
  const push = (sid: string | undefined) => {
    if (sid && known.has(sid) && !out.includes(sid)) out.push(sid);
  };
  const ch = params.get("ch");
  if (ch !== null) for (const code of ch.split(",")) push(byCode.get(code.trim()));
  for (const sid of params.getAll("sid")) push(sid);
  return { sids: out, explicit: ch !== null || params.has("sid") };
}

export function encodeSelection(params: URLSearchParams, sids: readonly string[], channels: Channel[]): URLSearchParams {
  const bySid = new Map(channels.map((c) => [c.sid, c.code]));
  const p = new URLSearchParams(params);
  p.delete("sid");
  p.set("ch", sids.map((s) => bySid.get(s)).filter(Boolean).join(","));
  return p;
}

// ---- saved views -------------------------------------------------------------------------------------

export type SavedView = { name: string; codes: string[]; minutes: number; saved: string };

export const VIEWS_KEY = "kal.live.views.v1";

export function loadViews(storage: Pick<Storage, "getItem"> = localStorage): SavedView[] {
  try {
    const raw = JSON.parse(storage.getItem(VIEWS_KEY) ?? "[]") as unknown;
    if (!Array.isArray(raw)) return [];
    return raw.filter(
      (v): v is SavedView =>
        !!v && typeof v.name === "string" && Array.isArray(v.codes) && v.codes.every((c: unknown) => typeof c === "string") && typeof v.minutes === "number",
    );
  } catch {
    return [];
  }
}

/** Saves or replaces (by name) a view; returns the new list. */
export function saveView(view: Omit<SavedView, "saved">, storage: Pick<Storage, "getItem" | "setItem"> = localStorage, now = new Date()): SavedView[] {
  const list = loadViews(storage).filter((v) => v.name !== view.name);
  list.push({ ...view, saved: now.toISOString() });
  list.sort((a, b) => a.name.localeCompare(b.name));
  storage.setItem(VIEWS_KEY, JSON.stringify(list));
  return list;
}

export function deleteView(name: string, storage: Pick<Storage, "getItem" | "setItem"> = localStorage): SavedView[] {
  const list = loadViews(storage).filter((v) => v.name !== name);
  storage.setItem(VIEWS_KEY, JSON.stringify(list));
  return list;
}

/**
 * NET, STA, LOC and CHA from an FDSN source identifier ("FDSN:XX_ST01_00_H_H_Z" → XX, ST01, 00, HHZ). SEED
 * channels have single-letter band, source and subsource; longer ones are joined as they are. null when the
 * string is not an FDSN SID.
 */
export function parseSid(sid: string): { network: string; station: string; location: string; channel: string; code: string } | null {
  if (!sid.startsWith("FDSN:")) return null;
  const parts = sid.slice(5).split("_");
  if (parts.length < 6) return null;
  const [network, station, location, ...rest] = parts as [string, string, string, ...string[]];
  const channel = rest.join("");
  return { network, station, location, channel, code: `${network}.${station}.${location}.${channel}` };
}
