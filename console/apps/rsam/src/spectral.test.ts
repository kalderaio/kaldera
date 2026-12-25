import { describe, expect, it } from "vitest";
import { format } from "@openkaldera/app-sdk";
import type { SeriesColumns, StreamInfo } from "@openkaldera/sdk";
import { rsamMessages } from "./messages";
import {
  bandEdges,
  bandFromText,
  bandIndex,
  colourIndex,
  COLOURMAP,
  defaultBands,
  dsarVerdict,
  fiVerdict,
  hasSpectral,
  logLimits,
  parseRange,
  pointStep,
  rangeParams,
  rangeProblem,
  recentMedian,
  resolveRange,
  rollingMedian,
  scaleOf,
  stationStreams,
  timeTicks,
  toPixelColumns,
  toTrend,
  unscale,
  verdictText,
} from "./spectral";

const stream = (station: string, location: string, channel: string, extra: Partial<StreamInfo> = {}): StreamInfo => ({
  sid: `FDSN:XX_${station}_${location}_${channel.split("").join("_")}`,
  network: "XX",
  station,
  location,
  channel,
  kind: location === "00" ? "waveform" : "scalar",
  sample_rate: location === "00" ? 100 : 1 / 60,
  sensor: "",
  ...extra,
});

const cols = (t: number[], v: number[], gaps: { start: number; end: number }[] = []): SeriesColumns => ({
  t: Float64Array.from(t),
  min: Float64Array.from(v),
  max: Float64Array.from(v),
  decimated: false,
  gaps,
});

describe("streams", () => {
  it("reads SSAM bands from SS.UX0…UXF, lowest first", () => {
    expect(bandIndex("UX0")).toBe(0);
    expect(bandIndex("UXA")).toBe(10);
    expect(bandIndex("UXF")).toBe(15);
    expect(bandIndex("UXZ")).toBeNull();
    expect(bandIndex("HHZ")).toBeNull();
  });

  it("groups a station's RSAM, bands, Frequency Index, DSAR and reduced displacement", () => {
    const streams = [
      stream("ST02", "RS", "UXZ"),
      stream("ST01", "00", "HHZ"),
      stream("ST01", "RS", "UXZ"),
      stream("ST01", "SS", "UX0"),
      stream("ST01", "SS", "UXF"),
      stream("ST01", "FI", "UXZ"),
      stream("ST01", "DS", "UXZ"),
      stream("ST01", "DR", "UXB"),
      stream("ST01", "DR", "UXS"),
      stream("ST03", "00", "HHZ"),
    ];
    const [st1, st2] = stationStreams(streams);
    expect(st1!.station).toBe("ST01");
    expect(st1!.raw?.channel).toBe("HHZ");
    expect(st1!.bands.filter(Boolean)).toHaveLength(2);
    expect(st1!.bands[15]?.channel).toBe("UXF");
    expect(st1!.fi?.location).toBe("FI");
    expect([st1!.drBody?.channel, st1!.drSurface?.channel]).toEqual(["UXB", "UXS"]);
    expect(st2!.drSurface).toBeNull();
    expect(hasSpectral(st1!)).toBe(true);
    expect(st2!.station).toBe("ST02");
    expect(hasSpectral(st2!)).toBe(false);
    expect(stationStreams(streams).map((s) => s.station)).toEqual(["ST01", "ST02"]);
  });
});

describe("band edges", () => {
  it("defaults to 16 log-spaced bands from 0.25 to 25 Hz", () => {
    const b = defaultBands();
    expect(b).toHaveLength(16);
    expect(b[0]!.lo).toBeCloseTo(0.25);
    expect(b[15]!.hi).toBeCloseTo(25);
    for (let i = 1; i < 16; i++) expect(b[i]!.lo).toBeCloseTo(b[i - 1]!.hi);
    expect(b[1]!.hi / b[1]!.lo).toBeCloseTo(b[10]!.hi / b[10]!.lo);
  });

  it("takes edges a stream states, and the defaults for the others", () => {
    expect(bandFromText("SSAM band 1.5–2 Hz")).toEqual({ lo: 1.5, hi: 2 });
    expect(bandFromText("0.25-0.33 hz")).toEqual({ lo: 0.25, hi: 0.33 });
    expect(bandFromText("SSAM")).toBeNull();
    expect(bandFromText("3–2 Hz")).toBeNull();
    const bands = Array<StreamInfo | null>(16).fill(null);
    bands[0] = stream("ST01", "SS", "UX0", { sensor: "SSAM 0.2–0.3 Hz" });
    bands[1] = stream("ST01", "SS", "UX1", { sensor: "SSAM, derived" });
    const e = bandEdges(bands);
    expect(e[0]).toEqual({ lo: 0.2, hi: 0.3 });
    expect(e[1]).toEqual(defaultBands()[1]);
  });
});

describe("scale", () => {
  it("divides by the stream's gain, or by 1000", () => {
    expect(scaleOf(null)).toBe(1000);
    expect(scaleOf({ gain: undefined })).toBe(1000);
    expect(scaleOf({ gain: 100 })).toBe(100);
    const c = unscale(cols([0, 60], [-420, 1830]), 1000);
    expect(Array.from(c.min)).toEqual([-0.42, 1.83]);
    expect(Array.from(c.max)).toEqual([-0.42, 1.83]);
  });
});

describe("pixel columns", () => {
  it("keeps the largest value per column", () => {
    const out = toPixelColumns(cols([0, 60, 120, 180], [1, 5, 2, 3]), 0, 240, 2, 60);
    expect(Array.from(out)).toEqual([5, 3]);
  });

  it("spreads a sample over the columns it covers, and leaves uncovered columns as gaps", () => {
    const out = toPixelColumns(cols([0, 180], [4, 7]), 0, 240, 8, 60);
    expect(Array.from(out).map((v) => (Number.isNaN(v) ? null : v))).toEqual([4, 4, null, null, null, null, 7, 7]);
  });

  it("drops samples outside the range", () => {
    const out = toPixelColumns(cols([-120, 300], [9, 9]), 0, 240, 4, 60);
    expect(Array.from(out).every(Number.isNaN)).toBe(true);
  });

  it("covers a decimated bucket, not one sample period", () => {
    expect(pointStep(1 / 60, false, 0, 86400, 100)).toBeCloseTo(60);
    expect(pointStep(1 / 60, true, 0, 86400, 100)).toBeCloseTo(864);
  });
});

describe("colour scale", () => {
  it("maps log amplitude onto 256 colours, with gaps apart", () => {
    expect(colourIndex(10, 1, 3)).toBe(0);
    expect(colourIndex(1000, 1, 3)).toBe(255);
    expect(colourIndex(100, 1, 3)).toBe(128);
    expect(colourIndex(1e6, 1, 3)).toBe(255);
    expect(colourIndex(0, 1, 3)).toBe(0);
    expect(colourIndex(NaN, 1, 3)).toBe(-1);
  });

  it("is ordered in lightness from dark to light", () => {
    const lum = (i: number) => 0.2126 * COLOURMAP[i * 3]! + 0.7152 * COLOURMAP[i * 3 + 1]! + 0.0722 * COLOURMAP[i * 3 + 2]!;
    for (let i = 16; i < 256; i += 16) expect(lum(i)).toBeGreaterThan(lum(i - 16));
  });

  it("sets limits from robust percentiles of the positive values", () => {
    const row = Float32Array.from({ length: 1000 }, (_, i) => 10 ** (1 + (2 * i) / 999));
    const l = logLimits([row, Float32Array.from([NaN, 0, -1])])!;
    expect(l.lo).toBeCloseTo(1.04, 1);
    expect(l.hi).toBeCloseTo(2.99, 1);
    expect(logLimits([Float32Array.from([NaN])])).toBeNull();
    expect(logLimits([Float32Array.from([50, 50])])).toEqual({ lo: Math.log10(50) - 0.5, hi: Math.log10(50) + 0.5 });
  });
});

describe("trends", () => {
  it("breaks the line at gaps", () => {
    const tr = toTrend(cols([0, 60, 600, 660], [1, 2, 3, 4], [{ start: 90, end: 600 }]));
    expect(tr.t).toEqual([0, 60, 90, 600, 660]);
    expect(tr.v).toEqual([1, 2, null, 3, 4]);
  });

  it("uses the bucket midpoint when decimated", () => {
    const tr = toTrend({ t: Float64Array.from([0]), min: Float64Array.from([1]), max: Float64Array.from([3]), decimated: true, gaps: [] });
    expect(tr.v).toEqual([2]);
    expect(tr.lo).toEqual([1]);
    expect(tr.hi).toEqual([3]);
  });

  it("takes a trailing rolling median over the window, skipping gaps", () => {
    const t = [0, 60, 120, 180, 240, 300];
    const v = [1, 9, 2, null, 8, 3];
    expect(rollingMedian(t, v, 180)).toEqual([1, 5, 2, null, 5, 5.5]);
    expect(rollingMedian(t, v, 1)).toEqual([1, 9, 2, null, 8, 3]);
  });

  it("takes the median of the last window before the newest point", () => {
    const tr = toTrend(cols([0, 4000, 5000, 7200], [10, 1, 2, 3]));
    expect(recentMedian(tr, 3600)).toBe(2);
    expect(recentMedian(toTrend(null), 3600)).toBeNull();
  });
});

describe("verdict", () => {
  const t = (key: keyof typeof rsamMessages.en, values?: Record<string, string | number>) => format(rsamMessages, key, values, "en");

  it("compares the Frequency Index by difference", () => {
    expect(fiVerdict(-0.42, -0.61)).toMatchObject({ key: "fiAbove" });
    expect(fiVerdict(-0.8, -0.61)).toMatchObject({ key: "fiBelow" });
    expect(fiVerdict(-0.6, -0.61)).toMatchObject({ key: "fiNear" });
    expect(fiVerdict(null, -0.61)).toEqual({ key: "fiNone" });
    expect(verdictText(t, fiVerdict(-0.42, -0.61))).toBe("Frequency Index is -0.42, 0.19 above its 7-day median of -0.61.");
  });

  it("compares DSAR by ratio", () => {
    expect(dsarVerdict(1.8, 1)).toMatchObject({ key: "dsarRatio", ratio: 1.8 });
    expect(dsarVerdict(1.05, 1)).toMatchObject({ key: "dsarNear" });
    expect(dsarVerdict(1, 0)).toEqual({ key: "dsarNone" });
    expect(verdictText(t, dsarVerdict(2.7, 1.5))).toBe("DSAR is 2.70, 1.8 times its 7-day median of 1.50.");
    expect(verdictText(t, dsarVerdict(null, null))).toBe("No DSAR in the past 7 days.");
  });
});

describe("range", () => {
  it("reads a preset, the older window parameter, or a custom range from the URL", () => {
    expect(parseRange(new URLSearchParams())).toEqual({ kind: "preset", preset: "24h" });
    expect(parseRange(new URLSearchParams("range=30d"))).toEqual({ kind: "preset", preset: "30d" });
    expect(parseRange(new URLSearchParams("window=7d"))).toEqual({ kind: "preset", preset: "7d" });
    expect(parseRange(new URLSearchParams("range=1y"))).toEqual({ kind: "preset", preset: "24h" });
    expect(parseRange(new URLSearchParams("start=2026-11-01T00:00:00Z&end=2026-11-02T00:00:00Z"))).toEqual({ kind: "custom", start: 1793491200, end: 1793577600 });
    expect(parseRange(new URLSearchParams("start=2026-11-02T00:00:00Z&end=2026-11-01T00:00:00Z")).kind).toBe("preset");
  });

  it("writes the range back, keeping other parameters", () => {
    const base = new URLSearchParams("station=ST01&window=7d");
    expect(rangeParams({ kind: "preset", preset: "6h" }, base).toString()).toBe("station=ST01&range=6h");
    expect(rangeParams({ kind: "preset", preset: "24h" }, base).toString()).toBe("station=ST01");
    expect(rangeParams({ kind: "custom", start: 1793491200, end: 1793577600 }, base).toString()).toBe("station=ST01&start=2026-11-01T00%3A00%3A00.000Z&end=2026-11-02T00%3A00%3A00.000Z");
  });

  it("resolves presets against now and checks custom ranges", () => {
    expect(resolveRange({ kind: "preset", preset: "6h" }, 100_000)).toEqual({ start: 100_000 - 21600, end: 100_000 });
    expect(rangeProblem(10, 5)).toBe("reversed");
    expect(rangeProblem(0, 32 * 86400)).toBe("tooLong");
    expect(rangeProblem(0, 30 * 86400)).toBeNull();
  });

  it("places time ticks on round steps", () => {
    expect(timeTicks(0, 86400, 6)).toEqual({ step: 6 * 3600, ticks: [0, 21600, 43200, 64800, 86400] });
    expect(timeTicks(100, 30 * 86400, 6).step).toBe(7 * 86400);
  });
});
