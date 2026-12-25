import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { daysBetween } from "../model/dates";
import { Gantt, type GanttRow, type GanttZoom } from "./Gantt";

const VIEW = 1000;
const range = { from: "2026-12-20", to: "2026-12-30" };
const rows: GanttRow[] = [{ id: "a", label: "Visit", from: "2026-12-22", to: "2026-12-24", tone: "accent", href: "/a", status: "To do" }];
const chart = (zoom?: GanttZoom) => (
  <MemoryRouter>
    <Gantt rows={rows} range={range} todayDay="2026-12-26" label="Tasks" zoom={zoom} />
  </MemoryRouter>
);
const figure = () => screen.getByRole("figure");
const drawnWidth = () => parseFloat(figure().querySelector("svg")!.getAttribute("width")!);
const bar = () => parseFloat(screen.getByRole("link").style.left);

describe("Gantt dates", () => {
  beforeEach(() => {
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(VIEW);
    vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockImplementation(function (this: HTMLElement) {
      return parseFloat(this.querySelector("svg")?.getAttribute("width") ?? "0");
    });
  });
  afterEach(() => (cleanup(), vi.restoreAllMocks()));

  it("go on past the tasks in both directions, and what is in view stays put", () => {
    render(chart("day"));
    const start = drawnWidth();
    expect(start).toBeGreaterThan((daysBetween(range.from, range.to) + 1) * 28 + VIEW);

    figure().scrollLeft = 100;
    const onScreen = bar() - 100;
    fireEvent.scroll(figure());
    expect(drawnWidth()).toBeGreaterThan(start);
    expect(bar() - figure().scrollLeft).toBe(onScreen);

    const wider = drawnWidth();
    figure().scrollLeft = wider - VIEW;
    fireEvent.scroll(figure());
    expect(drawnWidth()).toBeGreaterThan(wider);
  });

  it("come back to today, and keep their place when the zoom changes", () => {
    const { rerender } = render(chart("day"));
    const home = figure().scrollLeft;
    figure().scrollLeft = home + 280;
    fireEvent.click(screen.getByRole("button", { name: "Today" }));
    expect(figure().scrollLeft).toBeCloseTo(home, 5);

    const before = (home + VIEW / 2 - bar()) / 28;
    rerender(chart("week"));
    expect((figure().scrollLeft + VIEW / 2 - bar()) / 14).toBeCloseTo(before, 5);
  });

  it("fit the width without a zoom", () => {
    render(chart());
    expect(drawnWidth()).toBeLessThanOrEqual(VIEW);
    expect(screen.queryByRole("button", { name: "Today" })).toBeNull();
  });
});
