import { describe, expect, it } from "vitest";
import type { LiveFeed, MediaStream } from "@openkaldera/sdk";
import { camerasOf, camStatus, feedKey, groupByPlace, liveFor, recordedFor, stepCamera, stillFor } from "./cams";
import { camFromSids, galleryHref, liveHref, momentHref } from "./links";

const NOW = Date.parse("2026-12-05T10:00:00Z");
const feed = (id: string, site: string, ready = false) => ({ id, site_id: site, label: id.toUpperCase(), path: `live/${id}`, state: { ready, viewers: 0 } }) as LiveFeed;
const stream = (sid: string, kind: string, ageS: number | null = 30) =>
  ({ sid, station: "ST01", kind, format: kind === "image" ? "jpeg" : "mp4", segment_seconds: 60, sensor: sid, latest: ageS === null ? null : { start: new Date(NOW - ageS * 1000).toISOString(), sha256: "h", size: 1 } }) as MediaStream;
const SITES = [
  { id: "site-st01", kind: "station", code: "ST01", display_name: "Station 1" },
  { id: "site-pos", kind: "post", code: null, display_name: "Pos Alpha" },
];
const cams = camerasOf([feed("crater", "site-st01", true), feed("alpha", "site-pos")], [stream("clip", "video"), stream("vis", "image")], SITES);

describe("cameras as one list", () => {
  it("sorts by place, then live, stills, clips; a feed at a station takes its code", () => {
    expect(cams.map((c) => [c.place, c.kind, c.key])).toEqual([
      ["Pos Alpha", "live", "feed:alpha"],
      ["ST01", "live", "feed:crater"],
      ["ST01", "still", "vis"],
      ["ST01", "clip", "clip"],
    ]);
    expect(groupByPlace(cams).map(([p, l]) => [p, l.length])).toEqual([["Pos Alpha", 1], ["ST01", 3]]);
    expect(camerasOf([feed("x", "site-x")], [], null)[0]).toMatchObject({ place: "site-x", station: null });
  });
  it("links a live feed and the recordings at the same station", () => {
    const crater = cams.find((c) => c.key === feedKey("crater"));
    expect(recordedFor(crater, cams).map((s) => s.sid)).toEqual(["vis", "clip"]);
    expect(recordedFor(cams[0], cams)).toEqual([]);
    expect(liveFor(cams.find((c) => c.key === "vis"), cams)?.key).toBe("feed:crater");
  });
  it("steps through the list, wrapping", () => {
    expect(stepCamera(cams, "clip", 1)?.key).toBe("feed:alpha");
    expect(stepCamera(cams, "feed:alpha", -1)?.key).toBe("clip");
    expect(stepCamera(cams, "gone", 1)?.key).toBe("feed:alpha");
  });
  it("gives each camera a state: streams by age, feeds by the relay", () => {
    expect(camStatus(cams[2]!, NOW, false)).toMatchObject({ status: "ok", label: "live" });
    expect(camStatus({ ...cams[2]!, stream: stream("v", "image", 600) }, NOW, false).label).toBe("stale");
    expect(camStatus({ ...cams[2]!, stream: stream("v", "image", 99_999) }, NOW, false).label).toBe("offline");
    expect(camStatus(cams[1]!, NOW, false).label).toBe("live");
    expect(camStatus(cams[0]!, NOW, false).label).toBe("onDemand");
    expect(camStatus(cams[1]!, NOW, true).label).toBe("offline");
  });
});

describe("links between the views", () => {
  it("keeps the camera and the moment", () => {
    expect(liveHref("feed:crater", "2026-12-05T09:00:00.000Z")).toBe("live?cam=feed%3Acrater&at=2026-12-05T09%3A00%3A00.000Z");
    expect(liveHref(null)).toBe("live");
    const g = new URLSearchParams(galleryHref(cams[1], cams, "2026-12-05T09:00:00.000Z").split("?")[1]);
    expect(g.getAll("cam")).toEqual(["vis", "clip"]);
    expect([g.get("from"), g.get("to"), g.get("at")]).toEqual(["2026-12-05T08:30:00.000Z", "2026-12-05T09:30:00.000Z", "2026-12-05T09:00:00.000Z"]);
    expect(galleryHref(cams[0], cams)).toBe("gallery");
    expect(new URLSearchParams(momentHref("2026-12-05T09:00:00.000Z").split("?")[1]).has("cam")).toBe(false);
  });
  it("comes back from the gallery to the station's live feed when there is one", () => {
    expect(camFromSids(["vis"], cams)?.key).toBe("feed:crater");
    expect(camFromSids(["clip"], camerasOf([], [stream("clip", "video")], SITES))?.key).toBe("clip");
    expect(camFromSids([], cams)).toBeUndefined();
  });
});

describe("the still a live feed shows first", () => {
  it("is the feed's chosen stream, else its station's first stills", () => {
    const crater = cams.find((c) => c.key === feedKey("crater"))!;
    expect(stillFor(crater, cams)?.sid).toBe("vis");
    const chosen = { ...crater, feed: { ...crater.feed!, still_sid: "clip" } };
    expect(stillFor(chosen, cams)?.sid).toBe("clip");
    expect(stillFor(cams.find((c) => c.key === feedKey("alpha")), cams)).toBeUndefined();
    expect(stillFor(cams.find((c) => c.key === "vis"), cams)).toBeUndefined();
  });
});
