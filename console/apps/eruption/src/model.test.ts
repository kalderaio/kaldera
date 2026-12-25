import { describe, expect, it } from "vitest";
import { format } from "@openkaldera/i18n";
import type { NetworkDocument } from "@openkaldera/registry";
import type { StationState, StreamInfo } from "@openkaldera/sdk";
import demo from "../../../src/test/fixtures/demo.json";
import type { Alarm, AviationState, Eruptions } from "./api";
import { eruptionMessages, type T } from "./messages";
import { concerns, fromInput, happenings, HOUR, isVertical, listStart, needs, pick, plumes, stationsOf, toInput, trend } from "./model";
import { answers, eruption } from "./test/fixtures";

const NOW = Date.parse("2026-12-05T03:20:00.000Z");
const at = (m: number) => new Date(NOW - m * 60_000).toISOString();
const t: T = (key, values) => format(eruptionMessages, key, values, "en");
const net = (demo as Record<string, unknown>)["/api/registry/v1/network"] as NetworkDocument;
const state = (key: string, status: StationState["status"]): [string, StationState] => [key, { key, network: "XX", station: key.slice(3), status, age: 4, streams: 1, stopped: 0, stopsAt: null, rootCause: null }];
const stream = (station: string, channel = "H_H_Z", rate = 100) => ({ sid: `FDSN:XX_${station}_00_${channel}`, network: "XX", station, location: "00", channel: channel.replaceAll("_", ""), sample_rate: rate }) as unknown as StreamInfo;
const alarm = (over: Partial<Alarm>): Alarm => ({ id: "a", source: "health", severity: "high", title: "Alarm", subject: { kind: "platform", id: "x" }, state: "raised", shelved: false, raised_at: at(5), acknowledged_by: "", ...over });
const due = (over: Partial<AviationState> = {}): AviationState => ({ volcano: "volcano1", colour_code: "red", last_notice: { id: "n", sent_at: at(10) }, open: null, due: { state: "ok", due_at: at(-60) }, ...over });

describe("times", () => {
  it.each(["Asia/Jakarta", "UTC", "America/Anchorage"])("a time typed in %s comes back as the same moment", (tz) => {
    expect(fromInput(toInput("2026-12-05T03:20:00.000Z", tz), tz)).toBe("2026-12-05T03:20:00.000Z");
  });
  it("shows the volcano's wall time, not the viewer's", () => {
    expect(toInput("2026-12-05T20:20:00Z", "Asia/Jakarta")).toBe("2026-12-06T03:20");
    expect(fromInput("", "UTC")).toBeNull();
  });
  it("starts the list a day back, or before an eruption that began earlier", () => {
    expect(listStart(NOW, null)).toBe(NOW - 24 * HOUR);
    expect(listStart(NOW, eruption(NOW, { began_at: at(60 * 48) }))).toBe(NOW - 54 * HOUR);
    expect(listStart(NOW, eruption(NOW, { began_at: at(60 * 24 * 90) }))).toBe(NOW - 14 * 24 * HOUR);
  });
});

describe("stations", () => {
  const all = stationsOf(net, "volcano1", null);
  it("are the volcano's own in use, nearest first", () => {
    expect(all.length).toBeGreaterThan(3);
    const known = all.map((s) => s.km).filter((k): k is number => k !== null);
    expect(known).toEqual([...known].sort((a, b) => a - b));
    expect(stationsOf(net, "another", null)).toEqual([]);
  });
  it("a dead station gives its place to the next one", () => {
    const [first, second, third] = all.map((s) => s.code) as [string, string, string];
    const streams = all.map((s) => stream(s.code));
    const states = new Map(all.map((s, i) => state(s.key, i === 0 ? "stopped" : "ok")));
    const codes = (list: { station: { code: string } }[]) => list.map((p) => p.station.code);
    expect(codes(pick(stationsOf(net, "volcano1", states), streams, isVertical, true, 2))).toEqual([second, third]);
    expect(codes(pick(all, streams, isVertical, false, 2))).toEqual([first, second]);
  });
  it("takes a station's fastest vertical channel only", () => {
    const code = all[0]!.code;
    const got = pick(all, [stream(code, "H_H_N"), stream(code, "B_H_Z", 20), stream(code)], isVertical, false, 1);
    expect(got[0]!.stream.channel).toBe("HHZ");
  });
});

describe("alarms that concern this volcano", () => {
  it("leaves out another volcano's and keeps the platform's", () => {
    expect(concerns(alarm({ subject: { kind: "volcano", id: "volcano1" } }), "volcano1", net)).toBe(true);
    expect(concerns(alarm({ subject: { kind: "volcano", id: "volcano2" } }), "volcano1", net)).toBe(false);
    expect(concerns(alarm({ subject: { kind: "stream", id: "FDSN:XX_ST01_00_H_H_Z" } }), "volcano2", net)).toBe(false);
    expect(concerns(alarm({}), "volcano1", net)).toBe(true);
  });
  it("keeps an alarm about a station nobody knows", () => {
    expect(concerns(alarm({ subject: { kind: "station", id: "ZZ.NOPE" } }), "volcano1", net)).toBe(true);
  });
});

describe("what needs someone", () => {
  const quiet = { alarms: [], aviation: due(), current: null, lastReview: at(5000) };
  it("is empty when nothing waits", () => expect(needs(quiet)).toEqual({ items: [], moreAlarms: 0 }));
  it("puts the most severe alarms first and counts the rest", () => {
    const alarms = ["low", "high", "critical", "medium"].map((s) => alarm({ id: s, severity: s as Alarm["severity"] }));
    const got = needs({ ...quiet, alarms: [...alarms, alarm({ id: "taken", state: "acknowledged" }), alarm({ id: "shelved", shelved: true })] });
    expect(got.items.map((n) => n.id)).toEqual(["critical", "high", "medium"]);
    expect(got.moreAlarms).toBe(1);
  });
  it("asks for a notice and a level review that the eruption made necessary", () => {
    const current = eruption(NOW);
    const got = needs({ ...quiet, current, aviation: due({ last_notice: { id: "n", sent_at: at(500) } }) });
    expect(got.items).toMatchObject([{ kind: "notice", why: "none" }, { kind: "level" }]);
    expect(needs({ ...quiet, current, lastReview: at(5) }).items).toEqual([]);
    expect(needs({ ...quiet, current, lastReview: null }).items).toMatchObject([{ kind: "level" }]);
  });
  it("claims nothing about a review it could not read", () => {
    expect(needs({ ...quiet, current: eruption(NOW), lastReview: undefined }).items).toEqual([]);
  });
});

describe("what happened", () => {
  const name = (e: string) => e.split("@")[0]!;
  const scene = answers("erupting", NOW) as Record<string, any>;
  const input = () => ({
    record: scene["/api/events/v1/eruptions"] as Eruptions, notes: scene["/api/events/v1/eruption-notes"].notes, levels: scene["/api/events/v1/activity-levels"], alarms: scene["/api/alarms/v1/alarms"].alarms,
    notices: scene["/api/aviation/v1/notices"].notices, observations: scene["/api/aviation/v1/observations"].observations, broadcasts: scene["/api/broadcast/v1/broadcasts"].broadcasts, entries: scene["/api/obslog/v1/entries"].entries,
  });
  const list = (over = {}) => happenings(t, { ...input(), ...over }, NOW - 24 * HOUR, name, 2930);
  it("is newest first, from every source", () => {
    const got = list();
    expect(got.map((h) => Date.parse(h.at))).toEqual(got.map((h) => Date.parse(h.at)).sort((a, b) => b - a));
    expect(new Set(got.map((h) => h.kind))).toEqual(new Set(["seen", "alarm", "sent", "decision", "detected"]));
    expect(got.map((h) => h.text)).toContain("Eruption began: Glow and booming from the west post");
    expect(got.map((h) => h.text)).toContain("Plume 1,500 m above the summit, drifting south-west. Pyroclastic flow to the south-west. Booming heard");
  });
  it("shows a notice sent through Broadcast once", () => {
    expect(list().filter((h) => h.text.includes("2026/14")).map((h) => h.id)).toEqual(["n-1"]);
    expect(list({ notices: undefined }).some((h) => h.id === "bc-1")).toBe(true);
  });
  it("keeps an eruption taken back, without saying that one began", () => {
    const e = eruption(NOW, { status: "withdrawn", transitions: [{ at: at(39), transition: "declare", actor: "ana@x", comment: "" }, { at: at(20), transition: "withdraw", actor: "budi@x", comment: "It was a landslide" }] });
    const texts = happenings(t, { record: { current: null, eruptions: [e], proposals: [] } }, NOW - 24 * HOUR, name, null).map((h) => h.text);
    expect(texts).toEqual(["Eruption taken back: It was a landslide", "Eruption declared, later taken back"]);
  });
  it("leaves out what is older than its start", () => expect(happenings(t, input(), NOW - 10 * 60_000, name, 2930).map((h) => h.id)).toEqual(["note-1"]));
});

describe("plume and shaking", () => {
  const seen = (height_m: number | null, height_ref: string) => ({ id: "o", observed_at: at(3), height_m, height_ref, direction: "W", created_by: "" });
  it("measures from the summit, and drops a height it cannot convert", () => {
    expect(plumes([seen(5930, "amsl")], [], 2930)[0]!.height).toBe(3000);
    expect(plumes([seen(5930, "amsl")], [], null)).toEqual([]);
    expect(plumes([seen(null, "abv_source"), seen(800, "abv_source")], [], null).map((p) => p.height)).toEqual([800]);
  });
  it("calls a change only beyond a tenth", () => {
    const run = (last: number) => Array.from({ length: 60 }, (_, i) => ({ t: NOW - (59 - i) * 60_000, v: i >= 50 ? last : 100 }));
    expect([trend(run(150)), trend(run(104)), trend(run(60)), trend([])]).toEqual(["rising", "steady", "falling", "steady"]);
  });
});
