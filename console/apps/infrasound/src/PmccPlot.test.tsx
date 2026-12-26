import { act, cleanup, render } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { setZoneChoice, setZoneContext } from "@openkaldera/i18n";
import { PmccPlot } from "./PmccPlot";

afterEach(() => {
  cleanup();
  setZoneChoice("volcano");
  setZoneContext({ volcano: null });
});

it("puts its ticks on the whole hours of the chosen zone", () => {
  const from = Date.parse("2026-12-05T00:00:00Z");
  setZoneContext({ volcano: "Asia/Kolkata" });
  const { container } = render(<PmccPlot points={[]} from={from} to={from + 24 * 3600_000} vent={null} tolerance={10} detections={[]} />);
  const times = () => [...container.querySelectorAll("svg text")].map((x) => x.textContent!.trim()).filter((x) => /^\d\d:\d\d$/.test(x));
  expect(times()).toEqual(["08:00", "12:00", "16:00", "20:00", "00:00", "04:00"]);
  act(() => setZoneChoice("utc"));
  expect(times()).toEqual(["00:00", "04:00", "08:00", "12:00", "16:00", "20:00", "00:00"]);
});
