import { describe, expect, it } from "vitest";
import type { Observation } from "@openkaldera/sdk";
import { pageOf } from "./paging";
import { summarise, toSeries } from "./series";

const obs = (sec: number, value: number, seq: number): Observation => ({ time: new Date(Date.UTC(2026, 10, 28, 0, 0, sec)).toISOString(), value, seq, unit: "urad" }) as Observation;

describe("data explorer series", () => {
  it("summarises the samples and counts the gaps the chart draws", () => {
    const rows = [obs(0, 1, 1), obs(1, 3, 2), obs(2, -2, 3), obs(60, 4, 4)];
    const s = summarise(rows, toSeries(rows));
    expect(s).toEqual({ latest: 4, latestAt: rows[3]!.time, min: -2, max: 4, mean: 1.5, gaps: 1 });
    expect(summarise([], null)).toBeNull();
  });

  it("pages the samples newest first, never more than a page of rows", () => {
    const rows = Array.from({ length: 120 }, (_, i) => obs(i, i, i + 1));
    const p1 = pageOf(rows, 1, 50);
    expect(p1.pageCount).toBe(3);
    expect(p1.rows).toHaveLength(50);
    expect(p1.rows[0]!.seq).toBe(120);
    const p3 = pageOf(rows, 3, 50);
    expect(p3.rows.map((r) => r.seq)).toEqual(Array.from({ length: 20 }, (_, i) => 20 - i));
    expect(pageOf(rows, 99, 50).page).toBe(3);
  });
});
