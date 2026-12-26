import { afterEach, describe, expect, it } from "vitest";
import { MemoryRouter } from "react-router";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { GeoMap, type MapPoint } from "@openkaldera/ui";
import type { LinkFlowState, NetworkDocument } from "@openkaldera/registry";
import type { NetworkData } from "../shared/data";
import { FlowToggle } from "../shared/FlowToggle";
import { FlowPanel } from "./FlowPanel";

afterEach(cleanup);

const doc = {
  sites: [
    { id: "s1", kind: "station", code: "ST01", display_name: "Summit" },
    { id: "s2", kind: "station", code: "ST02", display_name: "East" },
    { id: "p", kind: "post", code: "", display_name: "Post" },
  ],
  links: [
    { id: "l1", kind: "radio", from_site_id: "s1", to_site_id: "p" },
    { id: "l2", kind: "radio", from_site_id: "s2", to_site_id: "p" },
  ],
} as unknown as NetworkDocument;
const panel = (flows: [string, LinkFlowState][]) => render(<MemoryRouter><FlowPanel {...({ doc, flows: new Map(flows), probes: new Map(), stationStatus: new Map(), now: 0 } as NetworkData)} /></MemoryRouter>);
const flowing: LinkFlowState = { flow: "flowing", reason: null, arriving: ["ST01"], missing: [] };

describe("data flow panel", () => {
  it("names the broken link, the stations it stops and what to check", () => {
    panel([["l1", flowing], ["l2", { flow: "down", reason: "linkDown", arriving: [], missing: ["ST02"] }]]);
    expect(screen.getByRole("status").textContent).toBe("1 of 2 links carry data now.");
    const row = within(screen.getByRole("listitem"));
    expect(row.getByText("Link down")).toBeTruthy();
    expect(row.getByText("Not arriving: ST02")).toBeTruthy();
    expect(row.getByRole("link").getAttribute("href")).toBe("/network/links?q=l2");
  });

  it("does not call unknown good", () => {
    panel([["l1", { flow: null, reason: null, arriving: [], missing: [] }]]);
    expect(screen.getByRole("status").textContent).toBe("No current status.");
    expect(screen.queryByText(/Data arrives over every link/)).toBeNull();
  });
});

describe("data flow on the map", () => {
  const point = (id: string, lon: number): MapPoint => ({ id, name: id, kind: "station", status: "online", lon, lat: -7.5 });
  const map = (still: boolean) =>
    render(<GeoMap label="Map" hiddenCount={0} still={still} points={[point("a", 100), point("b", 100.1), point("c", 100.2)]} links={[
      { id: "x", fromId: "a", toId: "b", kind: "radio", flow: "flowing" },
      { id: "y", fromId: "c", toId: "b", kind: "radio", flow: "down" },
    ]} />).container;

  it("moves only where data arrives, and stops when paused", () => {
    expect([...map(false).querySelectorAll("[data-moving]")].map((e) => e.getAttribute("data-flow"))).toEqual(["flowing"]);
    cleanup();
    expect(map(true).querySelectorAll("[data-moving]").length).toBe(0);
  });

  it("offers a pause button", () => {
    let still = false;
    render(<FlowToggle still={still} onChange={(v) => (still = v)} />);
    fireEvent.click(screen.getByRole("button", { name: "Pause animation" }));
    expect(still).toBe(true);
  });
});
