import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { DepthTime } from "./DepthTime";
import { Section } from "./DepthSection";
import type { Common } from "./marks";

const FONT = 12;
const c: Common = {
  placed: [],
  hover: null,
  setHover: () => {},
  open: () => {},
  tz: "UTC",
  start: Date.UTC(2026, 11, 1),
  end: Date.UTC(2026, 11, 2),
  label: "chart",
  compare: false,
  links: [],
  axes: { east: "E", north: "N", depth: "km depth", distance: "km", summit: "Summit", km: (n) => `${n} km` },
};

/** The axis title's baseline must sit a full line above the top tick label's baseline. */
function clear(svg: SVGSVGElement) {
  const texts = [...svg.querySelectorAll("text")];
  const title = texts.find((t) => t.textContent === "km depth")!;
  const top = Math.min(...texts.filter((t) => t.getAttribute("text-anchor") === "end" && /^-?\d+(\.\d+)?$/.test(t.textContent ?? "")).map((t) => Number(t.getAttribute("y"))));
  return top - Number(title.getAttribute("y"));
}

afterEach(cleanup);

describe("depth charts", () => {
  it("keep the depth axis title clear of the top depth label", () => {
    const a = render(<DepthTime {...c} depth={[-4, 12]} summitKm={2.9} />);
    expect(clear(a.container.querySelector("svg")!)).toBeGreaterThanOrEqual(FONT + 2);
    cleanup();
    const b = render(<Section {...c} axis="x" half={10} depth={[-4, 12]} summitKm={2.9} stations={[]} ends={["W", "E"]} />);
    expect(clear(b.container.querySelector("svg")!)).toBeGreaterThanOrEqual(FONT + 2);
  });
});
