import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import type { ChartBlock } from "../../contract_gen";
import { renderBlock, stubFetch, viewBlock } from "../../test/render";
import { BLOCK_ROWS } from "../../test/fixtures";
import { heatGrid, plotSpec } from "./ChartView";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const rowsOf = (id: string) => BLOCK_ROWS[`cv-views/${id}`]!.data as Record<string, unknown>[];
const chart = (id: string) => viewBlock(id) as ChartBlock;

describe("plotSpec", () => {
  it("puts right-axis series on their own scale and keeps markers", () => {
    const spec = plotSpec(chart("v1"), rowsOf("v1"), BLOCK_ROWS["cv-views/v1"]!.markers as Record<string, unknown>[], (i) => `c${i}`);
    expect(spec.time).toBe(true);
    expect(spec.x).toHaveLength(24);
    expect(spec.series.map((s) => [s.key, s.scale, s.colour])).toEqual([
      ["rsam", "y", "c0"],
      ["rate", "y2", "c1"],
    ]);
    expect(spec.markers).toEqual([{ t: Date.parse("2026-12-20T01:00:00.000Z") / 1000, label: "VTB M2.4" }]);
  });

  it("draws min and max as one envelope band", () => {
    const spec = plotSpec(chart("v6"), rowsOf("v6"));
    expect(spec.bands).toEqual([[1, 0]]);
    expect(spec.series.every((s) => s.edge)).toBe(true);
  });

  it("a single envelope series is a line, and scatter sorts by a numeric x with points only", () => {
    const one = plotSpec({ ...chart("v6"), series: [{ key: "max", label: "Max" }] }, rowsOf("v6"));
    expect(one.bands).toEqual([]);
    const scatter = plotSpec({ ...chart("v1"), chart: "scatter", x: "d", series: [{ key: "m", label: "M" }] }, [{ d: 5, m: 1 }, { d: 2, m: 3 }, { d: "x", m: 2 }]);
    expect(scatter.time).toBe(false);
    expect(scatter.x).toEqual([2, 5]);
    expect(scatter.series[0]!.values).toEqual([3, 1]);
    expect(scatter.series[0]!.points).toBe(true);
  });

  it("grids bands over time on a log scale when every value is positive", () => {
    const g = heatGrid(chart("v7"), rowsOf("v7"));
    expect(g.grid).toHaveLength(4);
    expect(g.grid[0]).toHaveLength(24);
    expect(g.log).toBe(true);
    expect(g.hi).toBeCloseTo(Math.log10(90 + 4 * 23));
  });
});

describe("chart block", () => {
  it("has a generated summary, a legend naming the right axis, and a table alternative with copy and CSV", async () => {
    stubFetch();
    renderBlock(viewBlock("v1"));
    const region = await screen.findByRole("region", { name: "Chart: RSAM ST01 and event rate" });
    expect(await within(region).findByText(/2 series, 24 points from .* RSAM ST01: 120 counts to 188 counts\. Events per hour: 2 to 4\. 1 marker: .* VTB M2\.4/)).toBeTruthy();
    expect(within(region).getByRole("list", { name: "Legend" }).textContent).toContain("Events per hour · right axis");
    expect(within(region).getByRole("img", { name: "RSAM ST01 and event rate" })).toBeTruthy();
    expect(within(region).getByText("Thinned to 24 of 1,440 points")).toBeTruthy();
    expect(within(region).queryByRole("button", { name: /^Copy/ })).toBeNull();
    expect(within(region).getByRole("link", { name: "Open in RSAM" }).getAttribute("href")).toBe("/rsam?station=ST01&range=24h");

    const toggle = within(region).getByRole("button", { name: "Show RSAM ST01 and event rate as a table" });
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    const table = within(region).getByRole("table", { name: "RSAM ST01 and event rate" });
    expect(within(table).getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["Time", "RSAM ST01 (counts)", "Events per hour"]);
    expect(within(region).getByRole("button", { name: "Copy the rows of RSAM ST01 and event rate" })).toBeTruthy();
    expect(within(region).getByRole("button", { name: "Download RSAM ST01 and event rate as CSV" })).toBeTruthy();
    expect(within(region).getByText("Showing 24 of 1,440")).toBeTruthy();
  });

  it("draws bars as a list per series", async () => {
    stubFetch();
    renderBlock(viewBlock("v5"));
    const list = await screen.findByRole("list", { name: "Events" });
    expect(within(list).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["MP17", "VTB4", "RF2"]);
  });

  it("draws SSAM bands as a heatmap with its colour scale and strongest band", async () => {
    stubFetch();
    renderBlock(viewBlock("v7"));
    const img = await screen.findByRole("img", { name: "SSAM ST01" });
    expect(img.tagName).toBe("CANVAS");
    expect(screen.getByText("Strongest in 1–2 Hz.")).toBeTruthy();
    expect(screen.getByText("Amplitude, low to high")).toBeTruthy();
  });

  it("keeps the service's summary for the envelope and names the band in the legend", async () => {
    stubFetch();
    renderBlock(viewBlock("v6"));
    expect(await screen.findByText("Amplitude envelope over the day.")).toBeTruthy();
    expect((await screen.findByRole("list", { name: "Legend" })).textContent).toContain("Maximum (counts), minimum to maximum");
  });
});
