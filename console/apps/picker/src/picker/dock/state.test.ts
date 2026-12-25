import { describe, expect, it } from "vitest";
import { liveFeedSchema, type LiveFeed, type MediaStream } from "@openkaldera/sdk";
import { dockCameras, galleryStreams } from "./cameras";
import { clampDock, DOCK_DEFAULT, DOCK_MAX, DOCK_MIN, drumEndFor, eventsRange, jumpWindow, linkedRange, nearestIndex, parseDock, pickerFocus, toggled, withDock } from "./state";

const T = Date.parse("2026-12-05T12:00:00Z");
const MIN = 60_000;
const H = 3600_000;

describe("the open panel in the URL", () => {
  it("reads only known panels", () => {
    expect(parseDock(new URLSearchParams("dock=gallery"))).toBe("gallery");
    expect(parseDock(new URLSearchParams("dock=nope"))).toBeNull();
    expect(parseDock(new URLSearchParams(""))).toBeNull();
  });

  it("sets and removes it, keeping the other parameters", () => {
    const p = new URLSearchParams("event=e1&volcano=volcano1");
    expect(withDock(p, "events").toString()).toBe("event=e1&volcano=volcano1&dock=events");
    expect(withDock(new URLSearchParams("event=e1&dock=events"), null).toString()).toBe("event=e1");
  });

  it("clicking the open panel's button closes it, another opens that one", () => {
    expect(toggled("events", "events")).toBeNull();
    expect(toggled("events", "alerts")).toBe("alerts");
    expect(toggled(null, "cameras")).toBe("cameras");
  });
});

describe("the panel's width", () => {
  it("stays within its bounds", () => {
    expect(clampDock(100)).toBe(DOCK_MIN);
    expect(clampDock(5000)).toBe(DOCK_MAX);
    expect(clampDock(400.4)).toBe(400);
    expect(clampDock(Number.NaN)).toBe(DOCK_DEFAULT);
  });

  it("takes at most half the workspace, but never less than its minimum", () => {
    expect(clampDock(600, 1000)).toBe(500);
    expect(clampDock(600, 400)).toBe(DOCK_MIN);
    expect(clampDock(300, 1000)).toBe(300);
  });
});

describe("the picker's time", () => {
  it("is the open event's onset, else the middle of the seismogram's window", () => {
    expect(pickerFocus({ start: T, end: T + 4 * MIN }, { start: T + MIN, end: T + 2 * MIN })).toEqual({ start: T + MIN, end: T + 2 * MIN, at: T + MIN, event: true });
    expect(pickerFocus({ start: T, end: T + 4 * MIN }, null)).toEqual({ start: T, end: T + 4 * MIN, at: T + 2 * MIN, event: false });
    expect(pickerFocus(null, null)).toBeNull();
  });

  it("a following panel shows a span either side of it, to the minute and never past now", () => {
    const focus = pickerFocus({ start: T, end: T + 4 * MIN + 20_000 }, null);
    const r = linkedRange(focus, true, T + 10 * H, 10 * MIN, H);
    expect(r).toEqual({ from: T - 8 * MIN, to: T + 13 * MIN, linked: true });
    const late = linkedRange(focus, true, T + 5 * MIN, 10 * MIN, H);
    expect(late.to).toBe(T + 6 * MIN);
  });

  it("small moves of the window within the minute keep the same range (no refetch)", () => {
    const a = linkedRange(pickerFocus({ start: T + 1000, end: T + 61_000 }, null), true, T + H, 10 * MIN, H);
    const b = linkedRange(pickerFocus({ start: T + 5000, end: T + 65_000 }, null), true, T + H, 10 * MIN, H);
    expect(a).toEqual(b);
  });

  it("not following, or with nothing open, shows the recent past", () => {
    const focus = pickerFocus({ start: T, end: T + MIN }, null);
    expect(linkedRange(focus, false, T + 30_000, 10 * MIN, H)).toEqual({ from: T + MIN - H, to: T + MIN, linked: false });
    expect(linkedRange(null, true, T + 30_000, 10 * MIN, H).linked).toBe(false);
  });

  it("the events panel keeps the last day unless the picker is older than that", () => {
    const now = T + 30 * MIN;
    expect(eventsRange(pickerFocus({ start: T - H, end: T }, null), true, now)).toEqual({ from: T - 24 * H, to: T + 2 * H, linked: false });
    expect(eventsRange(pickerFocus({ start: T - 48 * H, end: T - 48 * H + MIN }, null), true, now)).toEqual({ from: T - 54 * H, to: T - 41 * H, linked: true });
    expect(eventsRange(pickerFocus({ start: T - 48 * H, end: T - 48 * H + MIN }, null), false, now).linked).toBe(false);
  });
});

describe("jumping the picker to a time", () => {
  it("opens the usual selection length centred on it", () => {
    expect(jumpWindow(T, 5)).toEqual({ start: T - 2.5 * MIN, end: T + 2.5 * MIN });
  });

  it("scrolls the drum only when the window is off it, and back to live when it would reach now", () => {
    const shown = { first: T - 12 * H, last: T };
    expect(drumEndFor({ start: T - H, end: T - H + MIN }, shown, 12 * H, T)).toBeUndefined();
    expect(drumEndFor({ start: T - 20 * H, end: T - 20 * H + MIN }, shown, 12 * H, T)).toBe(T - 20 * H + MIN + 6 * H);
    expect(drumEndFor({ start: T - 2 * H, end: T + MIN }, shown, 12 * H, T)).toBeNull();
  });

  it("finds the capture nearest to a time", () => {
    const xs = [T - MIN, T + 20_000, T + MIN];
    expect(nearestIndex(xs, T, (x) => x)).toBe(1);
    expect(nearestIndex([], T, (x: number) => x)).toBe(-1);
  });
});

const feed = (id: string, site: string): LiveFeed => liveFeedSchema.parse({ id, site_id: site, label: id, path: `live/${id}`, state: null });
const stream = (sid: string, station: string, kind = "image", sensor = ""): MediaStream => ({
  sid, network: "XX", station, kind, format: kind === "image" ? "jpeg" : "mp4", segment_seconds: 30, sensor, restricted: false, files: 1, bytes: 1, files_24h: 1, bytes_24h: 1, latest: null, first: null,
});

describe("the panel's cameras", () => {
  const sites = [
    { id: "site-st01", kind: "station", code: "ST01", display_name: "ST01" },
    { id: "site-pos", kind: "post", code: null, display_name: "Post" },
  ];
  const stills = [stream("FDSN:XX_ST01_CM_Y_I_T", "ST01", "image", "thermal"), stream("FDSN:XX_ST01_CM_Y_I_V", "ST01"), stream("FDSN:XX_ST02_CM_Y_I_V", "ST02"), stream("FDSN:XX_ST01_CM_Y_V_V", "ST01", "video")];

  it("gives each live feed its station's visible still; the stills left over are cameras of their own, after the live ones; clips are not", () => {
    const cams = dockCameras([feed("st01-crater", "site-st01"), feed("post-cam", "site-pos")], stills, sites);
    expect(cams.map((c) => [c.key, c.still?.sid ?? null])).toEqual([
      ["feed:st01-crater", "FDSN:XX_ST01_CM_Y_I_V"],
      ["feed:post-cam", null],
      ["FDSN:XX_ST01_CM_Y_I_T", "FDSN:XX_ST01_CM_Y_I_T"],
      ["FDSN:XX_ST02_CM_Y_I_V", "FDSN:XX_ST02_CM_Y_I_V"],
    ]);
  });

  it("puts the seismogram's stations first", () => {
    const cams = dockCameras([feed("st01-crater", "site-st01")], stills, sites, ["ST02"]);
    expect(cams[0]!.station).toBe("ST02");
  });

  it("without the registry, feeds have no station and stills stay separate", () => {
    const cams = dockCameras([feed("st01-crater", "site-st01")], stills, null);
    expect(cams.find((c) => c.feed)?.still).toBeNull();
    expect(cams.filter((c) => !c.feed)).toHaveLength(3);
  });

  it("the gallery offers stills before clips, visible before thermal", () => {
    expect(galleryStreams(stills).map((s) => s.sid)).toEqual(["FDSN:XX_ST01_CM_Y_I_V", "FDSN:XX_ST02_CM_Y_I_V", "FDSN:XX_ST01_CM_Y_I_T", "FDSN:XX_ST01_CM_Y_V_V"]);
  });
});
