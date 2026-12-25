import { describe, expect, it } from "vitest";
import { queryView, rangeExtent } from "./envelope";
import { decodeEnvelope, decodeWaveform, encodeEnvelope, encodeWaveform, FormatError } from "./format";
import { RequestGate } from "./gate";
import { Segment } from "./pyramid";
import { helicorderScale, NOISE_FRACTION, quantile, SCALE_ROWS, selectKth } from "./scale";
import { fft, spectrogram } from "./spectrogram";
import { helicorderRows, rowStart, splitAcrossRows, tickLabel, timeTicks, zoneOffsetMs } from "./time";

const rand = (seed: number) => () => {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 2 ** 32;
};

describe("wire formats", () => {
  it("decodes KALW segments exactly", () => {
    const buf = encodeWaveform([
      { startMs: 1_700_000_000_000.5, sampleRate: 100, samples: [1, -2, 2147483647, -2147483648] },
      { startMs: 1_700_000_010_000, sampleRate: 50, samples: [7] },
    ]);
    const segs = decodeWaveform(buf);
    expect(segs).toHaveLength(2);
    expect(segs[0]!.startMs).toBe(1_700_000_000_000.5);
    expect(Array.from(segs[0]!.samples)).toEqual([1, -2, 2147483648, -2147483648]); // float32 of int32 extremes
    expect(segs[1]!.sampleRate).toBe(50);
  });

  it("decodes KALE with empty buckets as +Inf/−Inf", () => {
    const e = decodeEnvelope(encodeEnvelope({ startMs: 60_000, bucketMs: 1000, min: [1, Infinity, -3], max: [2, -Infinity, 4] }));
    expect(e.bucketMs).toBe(1000);
    expect(e.min[1]).toBe(Infinity);
    expect(e.max[1]).toBe(-Infinity);
    expect(Array.from(e.max)).toEqual([2, -Infinity, 4]);
  });

  it("refuses wrong magic, version and truncation", () => {
    const b = encodeWaveform([{ startMs: 0, sampleRate: 100, samples: [1, 2, 3] }]);
    expect(() => decodeEnvelope(b)).toThrow(FormatError);
    const v2 = b.slice(0);
    new DataView(v2).setUint8(4, 2);
    expect(() => decodeWaveform(v2)).toThrow(/version/);
    expect(() => decodeWaveform(b.slice(0, b.byteLength - 2))).toThrow(/truncated/);
  });
});

describe("min/max pyramid", () => {
  it("matches a brute-force scan for random ranges, including after appends", () => {
    const r = rand(7);
    const n = 5000;
    const data = Float32Array.from({ length: n }, () => Math.round((r() - 0.5) * 1e6));
    const seg = new Segment({ startMs: 0, stepMs: 10, min: data.subarray(0, 3000) });
    for (let i = 3000; i < n; i++) seg.push(data[i]!);
    const out = new Float64Array(2);
    for (let q = 0; q < 2000; q++) {
      const a = Math.floor(r() * n);
      const b = a + 1 + Math.floor(r() * (n - a));
      seg.rangeMinMax(a, b, out);
      let lo = Infinity;
      let hi = -Infinity;
      for (let i = a; i < b; i++) {
        lo = Math.min(lo, data[i]!);
        hi = Math.max(hi, data[i]!);
      }
      expect([out[0], out[1]]).toEqual([lo, hi]);
    }
  });

  it("envelope segments ignore empty buckets and widen the newest bucket", () => {
    const seg = new Segment({ startMs: 0, stepMs: 1000, min: Float32Array.from([1, Infinity, 5]), max: Float32Array.from([2, -Infinity, 6]) });
    const out = new Float64Array(2);
    seg.rangeMinMax(0, 3, out);
    expect([out[0], out[1]]).toEqual([1, 6]);
    seg.push(0, 9);
    seg.widenLast(-4, 3);
    seg.rangeMinMax(0, 4, out);
    expect([out[0], out[1]]).toEqual([-4, 9]);
  });
});

describe("view queries", () => {
  const seg = new Segment({ startMs: 1000, stepMs: 10, min: Float32Array.from({ length: 1000 }, (_, i) => (i % 100 === 0 ? 500 : i % 7)) });

  it("gives one min and max per column, NaN outside the data", () => {
    const v = queryView([seg], { t0: 0, t1: 12_000, width: 120 });
    expect(v.kind).toBe("minmax");
    if (v.kind !== "minmax") return;
    expect(Number.isNaN(v.min[0])).toBe(true); // before the segment
    expect(Number.isNaN(v.min[119])).toBe(true); // after it
    expect(v.max[10]).toBe(500); // column 10 = [1000, 1100) holds sample 0 (a spike)
    expect(v.min[11]).toBe(0);
  });

  it("switches to points when a column holds fewer than two samples", () => {
    const v = queryView([seg], { t0: 1000, t1: 1500, width: 200 });
    expect(v.kind).toBe("points");
    if (v.kind !== "points") return;
    expect(v.x.length).toBeGreaterThanOrEqual(50);
    expect(v.y[0]).toBe(500); // sample 0: the view starts at the segment, so there is no lead-in sample
    expect(v.x[0]).toBe(0);
  });

  it("snaps columns to pyramid blocks by at most half a column", () => {
    const r = rand(11);
    const data = Float32Array.from({ length: 50_000 }, () => Math.round((r() - 0.5) * 1e5));
    const s = new Segment({ startMs: 0, stepMs: 10, min: data });
    for (const width of [97, 400, 1601]) {
      const v = queryView([s], { t0: 0, t1: 500_000, width });
      if (v.kind !== "minmax") throw new Error("expected minmax");
      const per = data.length / width;
      for (let c = 0; c < width; c++) {
        const a = Math.ceil(c * per);
        const b = Math.ceil((c + 1) * per);
        const slack = Math.ceil(per / 2);
        let innerLo = Infinity;
        let outerLo = Infinity;
        for (let i = Math.max(0, a - slack); i < Math.min(data.length, b + slack); i++) {
          outerLo = Math.min(outerLo, data[i]!);
          if (i >= a + slack && i < b - slack) innerLo = Math.min(innerLo, data[i]!);
        }
        expect(v.min[c]!).toBeGreaterThanOrEqual(outerLo);
        if (innerLo < Infinity) expect(v.min[c]!).toBeLessThanOrEqual(innerLo);
      }
    }
  });

  it("breaks the line between segments with a gap", () => {
    const a = new Segment({ startMs: 0, stepMs: 10, min: Float32Array.from([1, 2, 3]) });
    const b = new Segment({ startMs: 1000, stepMs: 10, min: Float32Array.from([4, 5, 6]) });
    const v = queryView([a, b], { t0: 0, t1: 1100, width: 1000 });
    expect(v.kind).toBe("points");
    if (v.kind === "points") expect(Array.from(v.x).some((x) => Number.isNaN(x))).toBe(true);
    expect(rangeExtent([a, b], 0, 2000)).toEqual([1, 6]);
  });
});

describe("time zones and helicorder rows", () => {
  const t = Date.UTC(2026, 10, 28, 3, 17, 45); // 10:17:45 WIB
  it("offsets", () => {
    expect(zoneOffsetMs("Asia/Jakarta", t)).toBe(7 * 3600_000);
    expect(zoneOffsetMs("Asia/Kolkata", t)).toBe(5.5 * 3600_000);
    expect(zoneOffsetMs("+05:30", t)).toBe(5.5 * 3600_000);
    expect(zoneOffsetMs("UTC", t)).toBe(0);
  });

  it("aligns rows to the local interval", () => {
    expect(rowStart(t, 30 * 60_000, "Asia/Jakarta")).toBe(Date.UTC(2026, 10, 28, 3, 0));
    // 24-hour rows start at local midnight: 00:00 WIB is 17:00 UTC the day before.
    expect(rowStart(t, 24 * 3600_000, "Asia/Jakarta")).toBe(Date.UTC(2026, 10, 27, 17, 0));
    // In India 1-hour rows start on the local hour, i.e. at :30 UTC.
    expect(rowStart(t, 3600_000, "Asia/Kolkata")).toBe(Date.UTC(2026, 10, 28, 2, 30));
    expect(rowStart(t, 3600_000, "+05:30")).toBe(Date.UTC(2026, 10, 28, 2, 30));
  });

  it("builds rows oldest first, ending with the row that holds the end", () => {
    const rows = helicorderRows(t, 12 * 3600_000, 30 * 60_000, "Asia/Jakarta");
    expect(rows).toHaveLength(24);
    expect(rows[23]!.start).toBe(Date.UTC(2026, 10, 28, 3, 0));
    expect(rows[0]!.start).toBe(Date.UTC(2026, 10, 27, 15, 30));
    expect(splitAcrossRows(rows[22]!.start + 25 * 60_000, rows[23]!.start + 5 * 60_000, rows)).toEqual([
      { row: 22, start: rows[22]!.start + 25 * 60_000, end: rows[23]!.start },
      { row: 23, start: rows[23]!.start, end: rows[23]!.start + 5 * 60_000 },
    ]);
  });

  it("ticks and labels in local time", () => {
    const ticks = timeTicks(t, t + 3600_000, 15 * 60_000, "Asia/Jakarta");
    expect(tickLabel(ticks[0]!, 15 * 60_000, "Asia/Jakarta")).toBe("10:30");
    expect(tickLabel(Date.UTC(2026, 10, 27, 17, 0), 3600_000, "Asia/Jakarta")).toBe("28/11");
  });
});

describe("robust scaling by selection", () => {
  it("selectKth equals sorting", () => {
    const r = rand(3);
    for (let trial = 0; trial < 50; trial++) {
      const a = Float64Array.from({ length: 1 + Math.floor(r() * 300) }, () => Math.floor(r() * 50));
      const sorted = Array.from(a).sort((x, y) => x - y);
      const k = Math.floor(r() * a.length);
      expect(selectKth(Float64Array.from(a), k)).toBe(sorted[k]);
    }
    expect(quantile([5, NaN, 1, 3], 0.5)).toBe(3);
  });

  it("one scale for all rows, from the background noise: an event does not shrink the others", () => {
    const row = (amp: number) => ({ min: new Float32Array(100).fill(-amp), max: new Float32Array(100).fill(amp) });
    const loud = row(10);
    loud.min.fill(-5000, 40, 60);
    loud.max.fill(5000, 40, 60);
    const s = helicorderScale([row(10), row(10), loud, row(10)]);
    expect(s.halfRange).toBe(10 / NOISE_FRACTION); // the noise fills a quarter of the half-row; the event clips
    expect(s.centres).toEqual([0, 0, 0, 0]);
  });

  it("the newest rows set the gain: a loud morning does not flatten the afternoon", () => {
    const row = (amp: number) => ({ min: new Float32Array(50).fill(-amp), max: new Float32Array(50).fill(amp) });
    const empty = { min: new Float32Array(50).fill(NaN), max: new Float32Array(50).fill(NaN) };
    const rows = [...Array.from({ length: 20 }, () => row(100_000)), ...Array.from({ length: SCALE_ROWS }, () => row(300)), empty];
    expect(helicorderScale(rows).halfRange).toBe(300 / NOISE_FRACTION);
    expect(Number.isNaN(helicorderScale([empty]).halfRange)).toBe(true);
  });
});

describe("request gate", () => {
  it("keeps one request in flight, replaces the pending one, and never applies an older response", async () => {
    const sent: number[] = [];
    const resolvers: (() => void)[] = [];
    const applied: number[] = [];
    const gate = new RequestGate<number, number>(
      (_id, req) => {
        sent.push(req);
        return new Promise<number>((res) => resolvers.push(() => res(req)));
      },
      (res) => applied.push(res),
    );
    gate.request(1);
    gate.request(2);
    gate.request(3); // replaces 2
    expect(sent).toEqual([1]);
    resolvers[0]!();
    await new Promise((r) => setTimeout(r, 0));
    expect(applied).toEqual([1]);
    expect(sent).toEqual([1, 3]);
    resolvers[1]!();
    await new Promise((r) => setTimeout(r, 0));
    expect(applied).toEqual([1, 3]);
    expect(gate.busy).toBe(false);
  });
});

describe("spectrogram", () => {
  it("finds a 5 Hz tone in 100 Hz data", () => {
    const re = new Float64Array([1, 0, 0, 0]);
    const im = new Float64Array(4);
    fft(re, im);
    expect(Array.from(re)).toEqual([1, 1, 1, 1]);
    const x = Float64Array.from({ length: 3000 }, (_, i) => Math.sin((2 * Math.PI * 5 * i) / 100));
    const s = spectrogram(x, 0, 100)!;
    const frame = s.db.subarray(0, s.bins);
    let best = 0;
    for (let k = 1; k < s.bins; k++) if (frame[k]! > frame[best]!) best = k;
    expect((best * s.fmax) / (s.bins - 1)).toBeCloseTo(5, 0);
  });
});
