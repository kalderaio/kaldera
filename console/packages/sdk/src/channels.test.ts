import { describe, expect, it } from "vitest";
import {
  addAll,
  bandsOf,
  decodeSelection,
  DEFAULT_FILTER,
  deleteView,
  encodeSelection,
  filterChannels,
  groupByStation,
  loadViews,
  saveView,
  shortLabel,
  sortSelection,
  stationState,
  threeComponents,
  toChannel,
  toggleStation,
  verticals,
  VIEWS_KEY,
  type Channel,
} from "./channels";
import type { StreamInfo } from "./waveforms";

const s = (sta: string, cha: string, loc = "00", kind: StreamInfo["kind"] = "waveform", rate = 100): StreamInfo => ({
  sid: `FDSN:XX_${sta}_${loc}_${cha.split("").join("_")}`,
  network: "XX",
  station: sta,
  location: loc,
  channel: cha,
  kind,
  sample_rate: rate,
  sensor: "",
});

const LIST: Channel[] = [
  s("ST01", "HHZ"), s("ST01", "HHN"), s("ST01", "HHE"),
  s("ST01", "HNZ", "10"), s("ST01", "HNN", "10"),
  s("ST02", "HHZ"), s("ST02", "HHN"), s("ST02", "HHE"),
  s("ST02", "UXZ", "RS", "scalar", 1 / 60),
  s("GWA", "LYC", ""),
  s("ST03", "EHZ", "00", "waveform", 50),
].map(toChannel);
const sid = (sta: string, cha: string, loc = "00") => LIST.find((c) => c.station === sta && c.channel === cha && c.location === loc)!.sid;
const SITES = new Map([["XX.ST01", "Summit west"], ["XX.ST02", "Crater rim"]]);

describe("channel codes", () => {
  it("parses band, instrument and component, and groups seismic instruments", () => {
    const c = toChannel(s("ST01", "HHZ"));
    expect([c.code, c.band, c.instrument, c.component, c.group]).toEqual(["XX.ST01.00.HHZ", "H", "H", "Z", "seismic"]);
    expect(toChannel(s("GWA", "LYC", "")).group).toBe("other"); // canary: hidden by the default filter
    expect(toChannel(s("ST02", "UXZ", "RS")).group).toBe("other"); // derived RSAM
    expect(shortLabel(toChannel(s("ST01", "HNZ", "10")))).toBe("ST01 10.HNZ");
  });
});

describe("filterChannels and search", () => {
  it("shows seismic channels by default (hides canaries and derived channels)", () => {
    const out = filterChannels(LIST, DEFAULT_FILTER);
    expect(out.some((c) => c.station === "GWA")).toBe(false);
    expect(out.some((c) => c.channel === "UXZ")).toBe(false);
    expect(out).toHaveLength(9);
  });
  it("filters by component, band and online", () => {
    expect(filterChannels(LIST, { ...DEFAULT_FILTER, components: new Set(["Z"]) }).map((c) => c.code)).toEqual(["XX.ST01.00.HHZ", "XX.ST01.10.HNZ", "XX.ST02.00.HHZ", "XX.ST03.00.EHZ"]);
    expect(filterChannels(LIST, { ...DEFAULT_FILTER, bands: new Set(["E"]) }).map((c) => c.station)).toEqual(["ST03"]);
    expect(filterChannels(LIST, { ...DEFAULT_FILTER, online: new Set([sid("ST02", "HHZ")]) })).toHaveLength(1);
    expect(filterChannels(LIST, { ...DEFAULT_FILTER, groups: new Set() })).toHaveLength(LIST.length);
  });
  it("matches station, site name, channel, code or SID; every term must match, ignoring case", () => {
    const q = (query: string) => filterChannels(LIST, { ...DEFAULT_FILTER, query }, SITES).map((c) => c.code);
    expect(q("st01 hhz")).toEqual(["XX.ST01.00.HHZ"]);
    expect(q("crater")).toEqual(["XX.ST02.00.HHZ", "XX.ST02.00.HHN", "XX.ST02.00.HHE"]);
    expect(q("XX.ST01.10")).toEqual(["XX.ST01.10.HNZ", "XX.ST01.10.HNN"]);
    expect(q("FDSN:XX_ST03")).toEqual(["XX.ST03.00.EHZ"]);
    expect(q("nothing-like-this")).toEqual([]);
  });
  it("lists bands in SEED rate order", () => {
    expect(bandsOf(LIST)).toEqual(["E", "H", "L", "U"]);
  });
  it("groups by station, Z before N before E", () => {
    const g = groupByStation(filterChannels(LIST, DEFAULT_FILTER));
    expect(g.map((x) => x.key)).toEqual(["XX.ST01", "XX.ST02", "XX.ST03"]);
    expect(g[0]!.channels.map((c) => c.code)).toEqual(["XX.ST01.00.HHZ", "XX.ST01.00.HHN", "XX.ST01.00.HHE", "XX.ST01.10.HNZ", "XX.ST01.10.HNN"]);
  });
});

describe("tri-state selection and the cap", () => {
  const st01 = groupByStation(LIST).find((g) => g.key === "XX.ST01")!.channels;
  it("reports none, some and all", () => {
    expect(stationState(st01, [])).toBe("none");
    expect(stationState(st01, [sid("ST01", "HHZ")])).toBe("some");
    expect(stationState(st01, st01.map((c) => c.sid))).toBe("all");
  });
  it("toggling a partly selected station selects the rest; a fully selected one clears", () => {
    const some = toggleStation([sid("ST01", "HHZ")], st01, 48);
    expect(some.selected).toHaveLength(5);
    expect(some.added).toBe(4);
    expect(toggleStation(some.selected, st01, 48).selected).toEqual([]);
  });
  it("never goes past the cap, and says how many did not fit", () => {
    const r = toggleStation([sid("ST02", "HHZ"), sid("ST02", "HHN")], st01, 4);
    expect(r.selected).toHaveLength(4);
    expect(r).toMatchObject({ added: 2, refused: 3 });
    expect(addAll(r.selected, [sid("ST03", "EHZ")], 4)).toMatchObject({ added: 0, refused: 1 });
  });
  it("picks all verticals of a result, and the most complete 3-component set of a station", () => {
    expect(verticals(filterChannels(LIST, DEFAULT_FILTER))).toHaveLength(4);
    expect(threeComponents(st01)).toEqual([sid("ST01", "HHZ"), sid("ST01", "HHN"), sid("ST01", "HHE")]);
  });
  it("sorts as selected or by station", () => {
    const byCode = new Map(LIST.map((c) => [c.sid, c]));
    const sel = [sid("ST02", "HHE"), sid("ST01", "HHN"), sid("ST01", "HHZ")];
    expect(sortSelection(sel, byCode, "selected")).toEqual(sel);
    expect(sortSelection(sel, byCode, "station")).toEqual([sid("ST01", "HHZ"), sid("ST01", "HHN"), sid("ST02", "HHE")]);
  });
});

describe("URL encoding", () => {
  it("writes compact ch= codes and reads them back in order", () => {
    const sel = [sid("ST02", "HHZ"), sid("ST01", "HNZ", "10")];
    const p = encodeSelection(new URLSearchParams("window=5&sid=old"), sel, LIST);
    expect(p.toString()).toBe("window=5&ch=XX.ST02.00.HHZ%2CXX.ST01.10.HNZ");
    expect(decodeSelection(p, LIST)).toEqual({ sids: sel, explicit: true });
  });
  it("still opens old sid= links, drops unknown codes and duplicates", () => {
    const p = new URLSearchParams();
    p.append("sid", sid("ST01", "HHZ"));
    p.append("sid", "FDSN:XX_NOPE_00_H_H_Z");
    p.set("ch", "XX.ST01.00.HHZ,XX.ST09.00.HHZ,XX.ST02.00.HHN");
    expect(decodeSelection(p, LIST).sids).toEqual([sid("ST01", "HHZ"), sid("ST02", "HHN")]);
  });
  it("tells an empty selection (ch=) from no selection at all", () => {
    expect(decodeSelection(new URLSearchParams("ch="), LIST)).toEqual({ sids: [], explicit: true });
    expect(decodeSelection(new URLSearchParams(""), LIST)).toEqual({ sids: [], explicit: false });
  });
});

describe("saved views", () => {
  const mem = () => {
    const m = new Map<string, string>();
    return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m };
  };
  it("saves, replaces by name, lists sorted, and deletes, under a versioned key", () => {
    const st = mem();
    saveView({ name: "Summit", codes: ["XX.ST01.00.HHZ"], minutes: 5 }, st, new Date("2026-11-28T00:00:00Z"));
    saveView({ name: "All Z", codes: ["XX.ST01.00.HHZ", "XX.ST02.00.HHZ"], minutes: 10 }, st);
    saveView({ name: "Summit", codes: ["XX.ST02.00.HHZ"], minutes: 1 }, st);
    expect(loadViews(st).map((v) => [v.name, v.codes.length, v.minutes])).toEqual([["All Z", 2, 10], ["Summit", 1, 1]]);
    expect(deleteView("All Z", st).map((v) => v.name)).toEqual(["Summit"]);
    expect(st.m.has(VIEWS_KEY)).toBe(true);
  });
  it("ignores corrupt storage", () => {
    const st = mem();
    st.setItem(VIEWS_KEY, "{not json");
    expect(loadViews(st)).toEqual([]);
    st.setItem(VIEWS_KEY, JSON.stringify([{ name: 1 }, { name: "ok", codes: ["a"], minutes: 5 }]));
    expect(loadViews(st).map((v) => v.name)).toEqual(["ok"]);
  });
});

describe("parseSid", () => {
  it("splits an FDSN source identifier into NET.STA.LOC.CHA", async () => {
    const { parseSid } = await import("./channels");
    expect(parseSid("FDSN:XX_ST01_00_H_H_Z")).toEqual({ network: "XX", station: "ST01", location: "00", channel: "HHZ", code: "XX.ST01.00.HHZ" });
    expect(parseSid("FDSN:XX_GWA__L_Y_C")?.code).toBe("XX.GWA..LYC");
    expect(parseSid("XX.ST01.00.HHZ")).toBeNull();
  });
});
