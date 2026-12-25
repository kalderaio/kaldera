import { describe, expect, it } from "vitest";
import { logContextParams, logVolumeSchema, type LogLine } from "@openkaldera/sdk";
import {
  contextAround,
  DEFAULT_PREFS,
  excludeLevel,
  facetRows,
  groupPatterns,
  includeLevel,
  levelState,
  lineId,
  newerOnly,
  patternOf,
  patternSearch,
  permalinkView,
  readPrefs,
  seriesTotals,
  shownLines,
  TAIL_START,
  tailReducer,
  tailStart,
  toggleFacet,
  zoomOut,
} from "./analysis";
import { bucketRange, chartData, parseView, updateView, viewParams } from "./model";

const view = (s = "") => parseView(new URLSearchParams(s));
const line = (time: string, message = "m", service = "fleet", over: Partial<LogLine> = {}): LogLine => ({ time, service, level: "info", message, request_id: "", fields: {}, raw: "", ...over });
const at = (sec: number) => `2026-11-29T11:00:${String(sec).padStart(2, "0")}.000000001Z`;

describe("facets", () => {
  it("adds and removes a name from those shown, and from those left out with ctrl", () => {
    const v = view("service=b");
    expect(toggleFacet(v, "service", "a", false)).toEqual({ services: ["a", "b"], notServices: [] });
    expect(toggleFacet(v, "service", "b", false)).toEqual({ services: [], notServices: [] });
    expect(toggleFacet(v, "service", "b", true)).toEqual({ services: [], notServices: ["b"] });
    const out = view("not_station=ST02");
    expect(toggleFacet(out, "station", "ST02", true)).toEqual({ stations: [], notStations: [] });
    expect(toggleFacet(out, "station", "ST02", false)).toEqual({ stations: ["ST02"], notStations: [] });
  });

  it("round-trips through the URL", () => {
    const p = updateView(new URLSearchParams("range=6h"), toggleFacet(view("range=6h"), "service", "rsam", true));
    expect(p.toString()).toBe("range=6h&not_service=rsam");
  });

  it("counts from the volume, keeps known and picked names, most lines first", () => {
    const totals = seriesTotals(logVolumeSchema.parse({ start: "", end: "", step_seconds: 60, by: "service", times: ["a", "b"], series: [{ key: "ingest", counts: [2, 3] }, { key: "fleet", counts: [7, 0] }] }));
    const rows = facetRows(totals, ["iam", "fleet"], view("not_service=qc&service=fleet"), "service");
    expect(rows).toEqual([
      { key: "fleet", count: 7, state: "in" },
      { key: "ingest", count: 5, state: null },
      { key: "iam", count: 0, state: null },
      { key: "qc", count: 0, state: "out" },
    ]);
    expect(facetRows(null, ["b", "a"], view(), "station").map((r) => [r.key, r.count])).toEqual([["a", null], ["b", null]]);
  });

  it("picks levels to show, or leaves one out with ctrl", () => {
    expect(includeLevel([], "error")).toEqual(["error"]);
    expect(includeLevel(["error"], "warn")).toEqual(["error", "warn"]);
    expect(includeLevel(["error"], "error")).toEqual([]);
    expect(excludeLevel([], "debug")).toEqual(["error", "warn", "info", "unknown"]);
    expect(excludeLevel(["error"], "error")).toEqual(["error"]);
    expect(levelState(["error"], "error")).toBe("in");
    expect(levelState(["error"], "warn")).toBeNull();
  });
});

describe("histogram", () => {
  const c = chartData(
    logVolumeSchema.parse({
      start: "2026-11-29T11:00:00Z",
      end: "2026-11-29T11:05:00Z",
      step_seconds: 60,
      by: "level",
      times: [0, 1, 2, 3, 4].map((m) => `2026-11-29T11:0${m}:00Z`),
      series: [{ key: "info", counts: [1, 2, 3, 4, 5] }],
    }),
  );

  it("turns a brush over bars into a fixed range that stops following", () => {
    const r = bucketRange(c, 3, 1)!;
    expect(r).toEqual({ kind: "custom", start: "2026-11-29T11:01:00.000Z", end: "2026-11-29T11:04:00.000Z" });
    expect(viewParams({ ...view("follow=1"), range: r, follow: false }).toString()).toBe("start=2026-11-29T11%3A01%3A00.000Z&end=2026-11-29T11%3A04%3A00.000Z");
  });

  it("zooms out around the middle, staying live when it reaches now", () => {
    const now = Date.parse("2026-11-29T12:00:00Z");
    expect(zoomOut({ kind: "custom", start: "2026-11-29T11:00:00Z", end: "2026-11-29T11:10:00Z" }, now)).toEqual({
      kind: "custom",
      start: "2026-11-29T10:55:00.000Z",
      end: "2026-11-29T11:15:00.000Z",
    });
    expect(zoomOut({ kind: "custom", start: "2026-11-29T11:50:00Z", end: null }, now)).toEqual({ kind: "custom", start: "2026-11-29T11:40:00.000Z", end: null });
    const wide = zoomOut({ kind: "preset", preset: "7d" }, now);
    expect(wide.kind === "custom" && now - Date.parse(wide.start)).toBe(7 * 86400_000);
  });
});

describe("follow", () => {
  const base = [line(at(5), "e"), line(at(3), "c")];

  it("puts new lines on top and drops those already shown at the boundary", () => {
    expect(newerOnly(base, [line(at(7), "g"), line(at(5), "e")]).map((l) => l.message)).toEqual(["g"]);
    expect(newerOnly(base, [line(at(5), "e2")]).map((l) => l.message)).toEqual(["e2"]);
    const s = tailReducer(TAIL_START, { type: "arrive", lines: [line(at(7), "g"), line(at(5), "e")], base });
    expect(s.live.map((l) => l.message)).toEqual(["g"]);
    expect(shownLines(s, base).map((l) => l.message)).toEqual(["g", "e", "c"]);
    expect(tailStart(s, base, 0)).toBe(at(7));
    expect(tailStart(TAIL_START, [], Date.parse("2026-11-29T10:00:00Z"))).toBe("2026-11-29T10:00:00.000Z");
  });

  it("holds new lines while paused and shows them on resume", () => {
    let s = tailReducer(TAIL_START, { type: "pause" });
    s = tailReducer(s, { type: "arrive", lines: [line(at(8), "h")], base });
    s = tailReducer(s, { type: "arrive", lines: [line(at(9), "i"), line(at(8), "h")], base });
    expect(s.live).toEqual([]);
    expect(s.pending.map((l) => l.message)).toEqual(["i", "h"]);
    expect(shownLines(s, base).map((l) => l.message)).toEqual(["e", "c"]);
    expect(tailStart(s, base, 0)).toBe(at(9));
    s = tailReducer(s, { type: "resume" });
    expect(s).toMatchObject({ paused: false, pending: [] });
    expect(shownLines(s, base).map((l) => l.message)).toEqual(["i", "h", "e", "c"]);
    expect(tailReducer(s, { type: "reset" })).toBe(TAIL_START);
  });

  it("returns the same state when nothing new arrived", () => {
    const s = tailReducer(TAIL_START, { type: "arrive", lines: [line(at(5), "e")], base });
    expect(s).toBe(TAIL_START);
  });

  it("drops base lines a refetch brought that the tail already shows", () => {
    const s = tailReducer(TAIL_START, { type: "arrive", lines: [line(at(7), "g"), line(at(6), "f")], base });
    const refetched = [line(at(7), "g"), line(at(6), "f"), ...base];
    expect(shownLines(s, refetched).map((l) => l.message)).toEqual(["g", "f", "e", "c"]);
  });
});

describe("context lines", () => {
  const anchor = line(at(10), "anchor", "ingest", { station: "ST01" });

  it("asks for the same source on each side, the lines after oldest first", () => {
    const now = Date.parse("2026-11-29T12:00:00Z");
    const before = logContextParams(anchor, "before", 10, now);
    expect(Object.fromEntries(before)).toEqual({ service: "ingest", station: "ST01", start: "2026-11-29T10:00:10.000Z", end: anchor.time, limit: "11" });
    const after = logContextParams(anchor, "after", 10, now);
    expect(Object.fromEntries(after)).toEqual({ service: "ingest", station: "ST01", start: anchor.time, end: "2026-11-29T12:00:00.000Z", direction: "forward", limit: "11" });
  });

  it("puts n lines each side in time order, without the line itself", () => {
    const before = [anchor, line(at(9), "b9", "ingest"), line(at(8), "b8", "ingest"), line(at(7), "b7", "ingest")];
    const after = [anchor, line(at(12), "a12", "ingest"), line(at(11), "a11", "ingest")];
    const c = contextAround(anchor, before, after, 2);
    expect(c.before.map((l) => l.message)).toEqual(["b8", "b9"]);
    expect(c.after.map((l) => l.message)).toEqual(["a11", "a12"]);
    expect(contextAround(anchor, undefined, undefined, 2)).toEqual({ before: [], after: [] });
  });

  it("links to a few minutes around the line, with the line open", () => {
    const v = permalinkView(view("follow=1&q=x"), anchor);
    expect(v.range).toEqual({ kind: "custom", start: "2026-11-29T10:55:10.000Z", end: "2026-11-29T11:05:10.000Z" });
    expect(v).toMatchObject({ follow: false, q: "x", line: lineId(anchor) });
    expect(parseView(viewParams(v)).line).toBe(`${anchor.time}|ingest|ST01`);
  });
});

describe("patterns", () => {
  it("masks the variable parts of a message", () => {
    expect(patternOf("2026-12-05 12:32:47,671 INFO rsam rsam XX.ST06: 1 of 1 minutes")).toBe("<*> INFO rsam rsam <*>: <*> of <*> minutes");
    expect(patternOf('authz: check failed; denying err="timeout"')).toBe("authz: check failed; denying err=<*>");
    expect(patternOf("segments uploaded")).toBe("segments uploaded");
  });

  it("groups lines by pattern, most frequent first, with the worst level", () => {
    const g = groupPatterns([
      line(at(3), "upload 3 files", "agent"),
      line(at(2), "upload 7 files", "agent", { level: "warn" }),
      line(at(1), "started", "fleet"),
      line(at(0), "upload 1 files", "ingest"),
    ]);
    expect(g.map((p) => [p.pattern, p.count, p.worst, p.services])).toEqual([
      ["upload <*> files", 3, "warn", ["agent", "ingest"]],
      ["started", 1, "info", ["fleet"]],
    ]);
    expect(g[0]!.example.time).toBe(at(3));
  });

  it("searches a pattern by its longest fixed part", () => {
    expect(patternSearch("<*> INFO spectral spectral <*> values over <*> minutes")).toBe("INFO spectral spectral");
    expect(patternSearch("<*>")).toBe("");
  });
});

describe("layout preferences", () => {
  it("reads what was kept, ignoring anything broken", () => {
    expect(readPrefs(null)).toEqual(DEFAULT_PREFS);
    expect(readPrefs("{oops")).toEqual(DEFAULT_PREFS);
    expect(readPrefs(JSON.stringify({ sidebar: false, wrap: true, hidden: ["level", "nope"], detailWidth: 5000 }))).toEqual({ ...DEFAULT_PREFS, sidebar: false, wrap: true, hidden: ["level"], detailWidth: 900 });
  });
});
