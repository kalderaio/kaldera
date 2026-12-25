import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { setLocale } from "@openkaldera/i18n";
import { PointPicker } from "./PointPicker";

beforeEach(() => {
  setLocale("en");
  vi.spyOn(SVGElement.prototype, "getBoundingClientRect").mockReturnValue({ left: 0, top: 0, width: 960, height: 560 } as DOMRect);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
const map = () => document.querySelector("figure svg")!;

describe("PointPicker", () => {
  it("gives the position under the pointer, around a summit", () => {
    const onChange = vi.fn();
    render(<PointPicker label="Station" value={null} onChange={onChange} near={{ lon: 100, lat: -7, name: "Summit" }} />);
    fireEvent.click(map(), { clientX: 480, clientY: 280 });
    const centre = onChange.mock.lastCall![0] as { lon: number; lat: number };
    expect(centre.lon).toBeCloseTo(100, 2);
    expect(centre.lat).toBeCloseTo(-7, 2);
    fireEvent.click(map(), { clientX: 580, clientY: 180 });
    const northEast = onChange.mock.lastCall![0] as { lon: number; lat: number };
    expect(northEast.lon).toBeGreaterThan(100.01);
    expect(northEast.lat).toBeGreaterThan(-6.99);
  });

  it("says how far the point is from the summit", () => {
    render(<PointPicker label="Station" value={{ lon: 100, lat: -7.045 }} onChange={() => {}} near={{ lon: 100, lat: -7, name: "Summit" }} />);
    expect(screen.getByText("5.0 km from Summit")).toBeTruthy();
  });

  it("comes closer with each click on the world, and goes back", () => {
    const seen: { lon: number; lat: number }[] = [];
    render(<PointPicker label="Summit" value={{ lon: 0, lat: 0 }} onChange={(p) => seen.push(p)} />);
    fireEvent.click(map(), { clientX: 500, clientY: 300 });
    fireEvent.click(map(), { clientX: 500, clientY: 300 });
    const step = seen[1]!.lon - seen[0]!.lon;
    expect(step).toBeGreaterThan(0);
    expect(step).toBeLessThan(3);
    fireEvent.click(screen.getByRole("button", { name: "Whole world" }));
    expect(screen.queryByRole("button", { name: "Whole world" })).toBeNull();
  });
});
