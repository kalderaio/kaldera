import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { placeLabels } from "@openkaldera/ui";
import { graphSchema } from "../api/schemas";
import { StationLabels } from "../volcano/StationLabels";
import { DependencyGraph } from "./DependencyGraph";

const code = (i: number) => `ST${String(i).padStart(3, "0")}`;
const graph = graphSchema.parse({
  generated_at: "2026-12-05T00:00:00Z",
  nodes: [
    ...Array.from({ length: 100 }, (_, i) => ({ id: code(i), kind: "station", label: code(i) })),
    ...["gw-a", "gw-b"].map((g) => ({ id: g, kind: "gateway", label: g })),
  ],
  edges: Array.from({ length: 100 }, (_, i) => ({ from: code(i), to: i < 50 ? "gw-a" : "gw-b", role: "gateway", group: "" })),
});

afterEach(cleanup);

describe("a network of 100 stations", () => {
  it("search leaves the station found and what it depends on", () => {
    render(<DependencyGraph graph={graph} conditions={new Map()} label="Network" />);
    const nodes = () => screen.getByRole("group", { name: "Network" }).querySelectorAll("button");
    expect(nodes()).toHaveLength(102);
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "ST007" } });
    expect([...nodes()].map((n) => n.title).sort()).toEqual(["ST007", "gw-a"]);
  });

  it("draws only the nodes asked for", () => {
    render(<DependencyGraph graph={graph} conditions={new Map()} only={new Set(["gw-b", "ST060"])} label="Network" />);
    expect(screen.getByRole("group", { name: "Network" }).querySelectorAll("button")).toHaveLength(2);
  });

  it("station codes on a drawing never overlap", () => {
    const at = Array.from({ length: 100 }, (_, i) => ({ code: code(i), x: 100 + (i % 10) * 30, y: 100 + Math.floor(i / 10) * 20 }));
    const { container } = render(<svg><StationLabels at={at} box={{ x: 0, y: 0, w: 620, h: 620 }} scale={1} /></svg>);
    const shown = container.querySelectorAll("text").length;
    expect(shown).toBeGreaterThan(0);
    expect(shown).toBeLessThan(100);
    const boxes = [...placeLabels(at.map((s) => ({ id: s.code, x: s.x, y: s.y, text: s.code })), 620, 620, { marker: 8 }).values()].flatMap((l) => (l ? [l.box] : []));
    expect(boxes).toHaveLength(shown);
  });
});
