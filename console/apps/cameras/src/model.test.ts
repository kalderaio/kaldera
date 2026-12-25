import { describe, expect, it } from "vitest";
import type { MediaStream } from "@openkaldera/sdk";
import { bytesPerDay, cameraName, cameraState, coverage, dayWindow, fromLocalInput, localDay, slots, sortCameras, toLocalInput, wallVerdict, storageSummary } from "./model";

const NOW = Date.parse("2026-11-29T10:00:00Z");
const cam = (over: Partial<MediaStream> = {}): MediaStream => ({
  sid: "FDSN:XX_ST01_CM_Y_I_V",
  network: "XX",
  station: "ST01",
  kind: "image",
  format: "jpeg",
  segment_seconds: 60,
  sensor: "Crater camera",
  restricted: false,
  files: 10,
  bytes: 1000,
  files_24h: 10,
  bytes_24h: 1000,
  latest: { start: new Date(NOW - 60_000).toISOString(), sha256: "a", size: 100 },
  first: null,
  ...over,
});
const ago = (s: number) => ({ start: new Date(NOW - s * 1000).toISOString(), sha256: "a", size: 1 });

describe("cameraState", () => {
  it("is ok within three intervals and slack, late up to twelve, then stopped", () => {
    expect(cameraState(cam({ latest: ago(200) }), NOW)).toBe("ok");
    expect(cameraState(cam({ latest: ago(400) }), NOW)).toBe("late");
    expect(cameraState(cam({ latest: ago(60 * 12 + 120) }), NOW)).toBe("stopped");
  });
  it("is unknown before the first file", () => {
    expect(cameraState(cam({ latest: null }), NOW)).toBe("unknown");
  });
  it("scales with the interval: a 5-minute clip is not late after 10 minutes", () => {
    expect(cameraState(cam({ kind: "video", segment_seconds: 300, latest: ago(600) }), NOW)).toBe("ok");
  });
});

describe("wall", () => {
  it("lists stopped before late and leaves never-seen cameras out of the headline", () => {
    const v = wallVerdict([cam({ sid: "a", latest: ago(400) }), cam({ sid: "b", latest: ago(9999) }), cam({ sid: "c", latest: null })], NOW);
    expect(v.kind).toBe("problems");
    if (v.kind === "problems") {
      expect(v.status).toBe("stopped");
      expect(v.problems.map((p) => p.stream.sid)).toEqual(["b", "a"]);
    }
    expect(wallVerdict([cam()], NOW)).toEqual({ kind: "ok", cameras: 1 });
    expect(wallVerdict([], NOW)).toEqual({ kind: "none" });
  });
  it("sorts problems first", () => {
    expect(sortCameras([cam({ sid: "ok" }), cam({ sid: "bad", latest: ago(9999) })], NOW).map((c) => c.sid)).toEqual(["bad", "ok"]);
  });
});

describe("names and times", () => {
  it("names a camera by its sensor, else station and channel", () => {
    expect(cameraName(cam())).toBe("Crater camera");
    expect(cameraName(cam({ sensor: "" }))).toBe("ST01 CMYIV");
  });
  it("round-trips local inputs and covers a whole local day", () => {
    const iso = "2026-11-29T03:15:00.000Z";
    expect(fromLocalInput(toLocalInput(iso))).toBe(iso);
    const w = dayWindow(localDay(Date.parse(iso)));
    expect(Date.parse(w.to) - Date.parse(w.from)).toBeGreaterThanOrEqual(23 * 3600_000);
    expect(Date.parse(w.from)).toBeLessThanOrEqual(Date.parse(iso));
    expect(Date.parse(w.to)).toBeGreaterThan(Date.parse(iso));
  });
});

describe("slots", () => {
  it("fills every bucket, expects nothing from the future and measures coverage", () => {
    const from = "2026-11-29T08:00:00Z";
    const to = "2026-11-29T12:00:00Z";
    const s = slots([{ start: "2026-11-29T08:00:00Z", files: 60 }, { start: "2026-11-29T09:00:00Z", files: 30 }], from, to, 3600, 60, NOW);
    expect(s.map((x) => [x.files, x.expected])).toEqual([[60, 60], [30, 60], [0, 0], [0, 0]]);
    expect(coverage(s)).toBe(0.75);
    expect(coverage(s.slice(2))).toBeNull();
  });
  it("expects nothing before the camera's first file", () => {
    const s = slots([{ start: "2026-11-29T09:00:00Z", files: 30 }], "2026-11-29T08:00:00Z", "2026-11-29T10:00:00Z", 3600, 60, NOW, "2026-11-29T09:30:00Z");
    expect(s.map((x) => x.expected)).toEqual([0, 30]);
    expect(coverage(s)).toBe(1);
  });
});

describe("storage", () => {
  it("totals the cameras and ranks them by what they store", () => {
    const s = storageSummary([cam({ sid: "a", bytes: 100, bytes_24h: 10, files: 4 }), cam({ sid: "b", bytes: 300, bytes_24h: 30, files: 6 })]);
    expect(s).toMatchObject({ bytes: 400, files: 10, day: 40, perYear: 40 * 365 });
    expect(s.rows.map((r) => [r.stream.sid, r.share])).toEqual([["b", 0.75], ["a", 0.25]]);
  });
  it("adds streams per day and keeps empty days", () => {
    const d = bytesPerDay(
      [{ buckets: [{ start: "2026-11-27T00:00:00Z", bytes: 5 }] }, { buckets: [{ start: "2026-11-27T00:00:00Z", bytes: 7 }, { start: "2026-11-29T00:00:00Z", bytes: 1 }] }],
      "2026-11-27T10:00:00Z",
      "2026-11-29T10:00:00Z",
    );
    expect(d).toEqual([{ day: "2026-11-27", bytes: 12 }, { day: "2026-11-28", bytes: 0 }, { day: "2026-11-29", bytes: 1 }]);
  });
});
