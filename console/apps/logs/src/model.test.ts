import { describe, expect, it } from "vitest";
import { logParams, logVolumeSchema, mergeOlderLines, type LogLine } from "@openkaldera/sdk";
import {
  bucketRange,
  chartData,
  isFiltered,
  isLive,
  levelCounts,
  normaliseLevels,
  OTHER,
  parseView,
  rangeProblem,
  resolveRange,
  timeMs,
  toFilters,
  toggleLevel,
  updateView,
  verdictOf,
  viewParams,
} from "./model";

const params = (s: string) => new URLSearchParams(s);

describe("view in the URL", () => {
  it("defaults to the last hour, every level, every service", () => {
    expect(parseView(params(""))).toEqual({
      range: { kind: "preset", preset: "1h" },
      services: [],
      stations: [],
      notServices: [],
      notStations: [],
      levels: [],
      q: "",
      requestId: "",
      by: "level",
      follow: false,
      line: "",
      mode: "lines",
    });
    expect(viewParams(parseView(params(""))).toString()).toBe("");
  });

  it("reads every filter and writes it back the same", () => {
    const s = "range=6h&service=fleet&service=ingest&station=ST01&station=ST01&level=warn&level=error&q=timeout&request_id=r-1&by=service&follow=1";
    const v = parseView(params(s));
    expect(v.range).toEqual({ kind: "preset", preset: "6h" });
    expect(v.services).toEqual(["fleet", "ingest"]);
    expect(v.stations).toEqual(["ST01"]);
    expect(v.levels).toEqual(["error", "warn"]);
    expect(v.q).toBe("timeout");
    expect(v.requestId).toBe("r-1");
    expect(v.by).toBe("service");
    expect(v.follow).toBe(true);
    expect(parseView(viewParams(v))).toEqual(v);
  });

  it("reads left-out names, the open line and the patterns view", () => {
    const v = parseView(params("not_service=rsam&not_service=qc&not_station=ST02&line=2026-11-29T11%3A00%3A00Z%7Cfleet%7C&mode=patterns"));
    expect(v.notServices).toEqual(["rsam", "qc"]);
    expect(v.notStations).toEqual(["ST02"]);
    expect(v.line).toBe("2026-11-29T11:00:00Z|fleet|");
    expect(v.mode).toBe("patterns");
    expect(parseView(viewParams(v))).toEqual(v);
    expect(toFilters(v)).toEqual({ lastSeconds: 3600, notServices: ["rsam", "qc"], notStations: ["ST02"] });
    expect(isFiltered(v)).toBe(true);
    expect(parseView(params("service=a&not_service=a")).notServices).toEqual([]);
    expect(parseView(params("mode=other")).mode).toBe("lines");
  });

  it("ignores unknown presets and levels, and treats every level as none", () => {
    expect(parseView(params("range=3y")).range).toEqual({ kind: "preset", preset: "1h" });
    expect(parseView(params("level=fatal&level=info")).levels).toEqual(["info"]);
    expect(parseView(params("level=debug&level=info&level=warn&level=error&level=unknown")).levels).toEqual([]);
  });

  it("takes a custom range over a preset, with an open end", () => {
    expect(parseView(params("range=6h&start=2026-11-29T10:00:00Z")).range).toEqual({ kind: "custom", start: "2026-11-29T10:00:00Z", end: null });
    expect(parseView(params("start=2026-11-29T10:00:00Z&end=bad")).range).toEqual({ kind: "custom", start: "2026-11-29T10:00:00Z", end: null });
    expect(parseView(params("start=nope")).range.kind).toBe("preset");
  });

  it("keeps other params and drops follow when the range does not end now", () => {
    const p = updateView(params("wall=1&follow=1"), { range: { kind: "custom", start: "2026-11-29T10:00:00Z", end: "2026-11-29T11:00:00Z" } });
    expect(p.get("wall")).toBe("1");
    expect(p.get("follow")).toBeNull();
    expect(p.get("start")).toBe("2026-11-29T10:00:00Z");
    expect(updateView(params("range=24h&q=x"), { q: "" }).toString()).toBe("range=24h");
  });
});

describe("filters", () => {
  it("does not count a station page's own station as a filter", () => {
    const v = parseView(params("station=ST01"));
    expect(isFiltered(v)).toBe(true);
    expect(isFiltered(v, { station: true })).toBe(false);
    expect(isFiltered({ ...v, q: "x" }, { station: true })).toBe(true);
  });
});

describe("range presets", () => {
  it("asks for the window ending now, so a refetch slides", () => {
    expect(toFilters(parseView(params("range=15m")))).toEqual({ lastSeconds: 900 });
    expect(toFilters(parseView(params("range=7d&service=fleet&level=error")))).toEqual({ lastSeconds: 604800, services: ["fleet"], levels: ["error"] });
    expect(toFilters(parseView(params("range=1h&station=ST01")))).toEqual({ lastSeconds: 3600, stations: ["ST01"] });
    expect(toFilters(parseView(params("start=2026-11-29T10:00:00Z&q=x&request_id=r")))).toEqual({ start: "2026-11-29T10:00:00Z", q: "x", requestId: "r" });
  });

  it("is live while the range ends now", () => {
    expect(isLive(parseView(params("range=24h")))).toBe(true);
    expect(isLive(parseView(params("start=2026-11-29T10:00:00Z")))).toBe(true);
    expect(isLive(parseView(params("start=2026-11-29T10:00:00Z&end=2026-11-29T11:00:00Z")))).toBe(false);
  });

  it("resolves to times and checks a custom range", () => {
    const now = Date.parse("2026-11-29T12:00:00Z");
    expect(resolveRange({ kind: "preset", preset: "6h" }, now)).toEqual({ start: now - 6 * 3600_000, end: now });
    expect(resolveRange({ kind: "custom", start: "2026-11-29T10:00:00Z", end: null }, now)).toEqual({ start: Date.parse("2026-11-29T10:00:00Z"), end: now });
    expect(rangeProblem(now, now - 1)).toBe("reversed");
    expect(rangeProblem(now - 8 * 86400_000, now)).toBe("tooLong");
    expect(rangeProblem(now - 7 * 86400_000, now)).toBeNull();
  });

  it("builds the API query; start is taken when the request is sent", () => {
    const now = Date.parse("2026-11-29T12:00:00Z");
    const p = logParams({ lastSeconds: 3600, services: ["a", "b"], stations: ["ST01"], notServices: ["c"], notStations: ["ST02"], levels: ["error"], q: "x", requestId: "r" }, now);
    expect(p.toString()).toBe("start=2026-11-29T11%3A00%3A00.000Z&service=a&service=b&station=ST01&not_service=c&not_station=ST02&level=error&q=x&request_id=r");
    expect(logParams({ start: "s", end: "e" }).toString()).toBe("start=s&end=e");
  });
});

describe("levels", () => {
  it("orders worst first", () => {
    expect(normaliseLevels(["debug", "error", "unknown", "warn"])).toEqual(["error", "warn", "debug", "unknown"]);
  });

  it("toggles from every level, and keeps one on", () => {
    expect(toggleLevel([], "debug")).toEqual(["error", "warn", "info", "unknown"]);
    expect(toggleLevel(["error", "warn", "info", "unknown"], "debug")).toEqual([]);
    expect(toggleLevel(["error"], "error")).toEqual(["error"]);
    expect(toggleLevel(["error"], "warn")).toEqual(["error", "warn"]);
  });
});

const volume = (over: Record<string, unknown> = {}) =>
  logVolumeSchema.parse({
    start: "2026-11-29T11:00:00Z",
    end: "2026-11-29T11:03:00Z",
    step_seconds: 60,
    by: "level",
    times: ["2026-11-29T11:00:00Z", "2026-11-29T11:01:00Z", "2026-11-29T11:02:00Z"],
    series: [
      { key: "info", counts: [10, 20, 30] },
      { key: "error", counts: [0, 5, 7] },
      { key: "warn", counts: [1, 0, 39] },
    ],
    ...over,
  });

describe("verdict", () => {
  it("counts errors and warnings from the volume by level", () => {
    const c = levelCounts(volume())!;
    expect(c).toEqual({ error: 12, warn: 40, info: 60, debug: 0, unknown: 0 });
    expect(verdictOf(c)).toEqual({ status: "stopped", key: "verdictErrorsWarnings", errors: 12, warnings: 40, total: 112 });
  });

  it("is quieter as the worst level goes down", () => {
    const base = { error: 0, warn: 0, info: 5, debug: 0, unknown: 0 };
    expect(verdictOf({ ...base, error: 2 })).toMatchObject({ status: "stopped", key: "verdictErrors" });
    expect(verdictOf({ ...base, warn: 3 })).toMatchObject({ status: "late", key: "verdictWarnings" });
    expect(verdictOf(base)).toMatchObject({ status: "ok", key: "verdictQuiet", total: 5 });
    expect(verdictOf({ ...base, info: 0 })).toMatchObject({ status: "unknown", key: "verdictNone" });
    expect(verdictOf(null)).toMatchObject({ status: "unknown", key: "verdictChecking" });
  });

  it("reads nothing from a volume by service", () => {
    expect(levelCounts(volume({ by: "service" }))).toBeNull();
  });
});

describe("chart data", () => {
  it("stacks levels worst first, one bucket per time", () => {
    const c = chartData(volume());
    expect(c.keys).toEqual(["error", "warn", "info"]);
    expect(c.buckets.map((b) => b.counts)).toEqual([[0, 1, 10], [5, 0, 20], [7, 39, 30]]);
    expect(c.buckets.map((b) => b.total)).toEqual([11, 25, 76]);
    expect(c.max).toBe(76);
    expect(c.buckets[1]).toMatchObject({ start: Date.parse("2026-11-29T11:01:00Z"), end: Date.parse("2026-11-29T11:02:00Z") });
  });

  it("stacks services largest first and folds the rest into other", () => {
    const series = ["a", "b", "c", "d"].map((key, i) => ({ key, counts: [i + 1, 0, 0] }));
    const c = chartData(volume({ by: "service", series }), 3);
    expect(c.keys).toEqual(["d", "c", OTHER]);
    expect(c.buckets[0]!.counts).toEqual([4, 3, 3]);
  });

  it("pads missing counts and ends the last bucket at the range end", () => {
    const c = chartData(volume({ end: "2026-11-29T11:02:30Z", series: [{ key: "info", counts: [1] }] }));
    expect(c.buckets.map((b) => b.counts)).toEqual([[1], [0], [0]]);
    expect(c.buckets[2]!.end).toBe(Date.parse("2026-11-29T11:02:30Z"));
  });
});

describe("picking bars", () => {
  const c = chartData(volume());
  it("narrows the range to one bucket", () => {
    expect(bucketRange(c, 1, 1)).toEqual({ kind: "custom", start: "2026-11-29T11:01:00.000Z", end: "2026-11-29T11:02:00.000Z" });
  });
  it("narrows to a dragged span in either direction", () => {
    expect(bucketRange(c, 2, 0)).toEqual({ kind: "custom", start: "2026-11-29T11:00:00.000Z", end: "2026-11-29T11:03:00.000Z" });
    expect(bucketRange(c, 5, 5)).toBeNull();
  });
  it("writes the picked range to the URL", () => {
    const p = updateView(params("range=1h&level=error"), { range: bucketRange(c, 1, 1)!, follow: false });
    expect(p.toString()).toBe("start=2026-11-29T11%3A01%3A00.000Z&end=2026-11-29T11%3A02%3A00.000Z&level=error");
  });
});

describe("load older", () => {
  const line = (time: string, message: string, service = "fleet"): LogLine => ({ time, service, level: "info", message, request_id: "", fields: {}, raw: "" });

  it("drops the lines at the boundary that were already shown", () => {
    const first = [line("2026-11-29T11:00:03.000000003Z", "c"), line("2026-11-29T11:00:01.000000001Z", "b")];
    const older = [line("2026-11-29T11:00:01.000000001Z", "b"), line("2026-11-29T11:00:01.000000001Z", "b2"), line("2026-11-29T11:00:00Z", "a")];
    expect(mergeOlderLines(first, older).map((l) => l.message)).toEqual(["c", "b", "b2", "a"]);
  });

  it("keeps a line at the boundary from another service", () => {
    const first = [line("2026-11-29T11:00:01Z", "b")];
    expect(mergeOlderLines(first, [line("2026-11-29T11:00:01Z", "b", "ingest")])).toHaveLength(2);
    expect(mergeOlderLines([], [line("2026-11-29T11:00:01Z", "b")])).toHaveLength(1);
  });

  it("reads nanosecond times", () => {
    expect(timeMs("2026-11-29T11:00:01.123456789Z")).toBe(Date.parse("2026-11-29T11:00:01.123Z"));
  });
});
