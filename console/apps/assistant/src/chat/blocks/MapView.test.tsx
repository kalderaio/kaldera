import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import type { MapBlock } from "../../contract_gen";
import { renderBlock, stubFetch, viewBlock } from "../../test/render";
import { BLOCK_ROWS } from "../../test/fixtures";
import { mapMarks } from "./MapView";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("map block", () => {
  it("places every layer's rows, skipping rows without a position", () => {
    const layers = BLOCK_ROWS["cv-views/v4"]!.layers as Record<string, unknown>[][];
    const marks = mapMarks(viewBlock("v4") as MapBlock, [...layers.slice(0, 2), [...layers[2]!, { label: "nowhere" }]]);
    expect(marks.map((m) => m.layer)).toEqual(["stations", "stations", "stations", "events", "events", "hotspots"]);
    expect(marks[3]!.magnitude).toBe(2.4);
  });

  it("draws the layers as named marks on the map with a legend, and as a table on request", async () => {
    stubFetch();
    renderBlock(viewBlock("v4"));
    const region = await screen.findByRole("region", { name: "Map: Stations and located events" });
    const legend = await within(region).findByRole("list", { name: "Legend" });
    expect(within(legend).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["Stations: 3", "Events: 2", "MODIS hotspots: 1"]);
    expect(within(region).getByRole("group", { name: /^Stations and located events/ })).toBeTruthy();
    expect(within(region).getByRole("img", { name: "Stations: ST01" })).toBeTruthy();
    expect(within(region).getByRole("img", { name: /^Events: ev-0214 · .*M 2\.4$/ })).toBeTruthy();
    expect(within(region).getByRole("img", { name: /^MODIS hotspots: Crater/ })).toBeTruthy();
    expect(within(region).getByText("3 stations, 2 located events, 1 hotspot")).toBeTruthy();

    fireEvent.click(within(region).getByRole("button", { name: "Show Stations and located events as a table" }));
    const table = within(region).getByRole("table", { name: "Stations and located events" });
    expect(within(table).getAllByRole("row")).toHaveLength(7);
    expect(within(region).getByRole("button", { name: "Copy the rows of Stations and located events" })).toBeTruthy();
  });
});
