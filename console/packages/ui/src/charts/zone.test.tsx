import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setZoneChoice, setZoneContext } from "@openkaldera/i18n";
import { TimeSeriesChart } from "./TimeSeriesChart";

const plots = vi.hoisted(() => [] as { tzDate: (s: number) => Date }[]);
vi.mock("uplot", () => ({
  default: class {
    static tzDate = (d: Date, zone: string) => Object.assign(new Date(d), { zone });
    constructor(o: { tzDate: (s: number) => Date }) {
      plots.push(o);
    }
    setScale() {}
    setData() {}
    setSize() {}
    destroy() {}
  },
}));

const T = Date.parse("2026-12-05T20:30:00Z") / 1000;
const zoneDrawn = () => (plots.at(-1)?.tzDate(T) as unknown as { zone: string } | undefined)?.zone;

beforeEach(() => {
  plots.length = 0;
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private fn: (e: unknown[]) => void) {}
      observe() {
        this.fn([{ contentRect: { width: 600, height: 200 } }]);
      }
      disconnect() {}
    },
  );
});
afterEach(() => {
  cleanup();
  setZoneChoice("volcano");
  setZoneContext({ volcano: null });
  vi.unstubAllGlobals();
});

it("draws the axis and the table in the chosen zone, and again when it changes", async () => {
  setZoneContext({ volcano: "Asia/Kolkata" });
  const v = Float64Array.from([1, 2]);
  render(<TimeSeriesChart label="Tremor" data={{ t: Float64Array.from([T, T + 60]), min: v, max: v, decimated: false, gaps: [] } as never} range={{ start: T, end: T + 60 }} />);
  await waitFor(() => expect(zoneDrawn()).toBe("Asia/Kolkata"));
  fireEvent.click(screen.getByRole("button", { name: /table/i }));
  expect(screen.getByRole("columnheader", { name: "Time (UTC+05:30)" })).toBeTruthy();
  expect(screen.getByRole("table").textContent).toContain("06 Dec 2026, 02:00:00");
  act(() => setZoneChoice("utc"));
  expect(screen.getByRole("columnheader", { name: "Time (UTC)" })).toBeTruthy();
  expect(screen.getByRole("table").textContent).toContain("05 Dec 2026, 20:30:00");
  fireEvent.click(screen.getByRole("button", { name: /chart/i }));
  await waitFor(() => expect(zoneDrawn()).toBe("UTC"));
  act(() => setZoneChoice("volcano"));
  await waitFor(() => expect(zoneDrawn()).toBe("Asia/Kolkata"));
});
