import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import type { NetworkDocument } from "./schema";
import { LocationPanel } from "./LocationPanel";

const doc = {
  volcanoes: [{ id: "volcano1", display_name: "Volcano 1", placement: { kind: "geo", lon: 100.4457, lat: -7.5407, elevation_m: 2930 } }],
  sites: [
    { id: "st01", kind: "station", display_name: "Summit west", code: "ST01", roles: [], monitors: ["volcano1"], placement: { kind: "geo", lon: 100.4368, lat: -7.5462, elevation_m: 2410 } },
    { id: "st02", kind: "station", display_name: "Hidden", code: "ST02", roles: [], monitors: ["volcano1"], placement: { kind: "redacted" } },
  ],
  links: [],
  assets: [],
} as unknown as NetworkDocument;

describe("LocationPanel", () => {
  it("describes a place in words: coordinates, elevation, and distance and direction from the summit", () => {
    render(<LocationPanel doc={doc} target={{ type: "site", id: "st01" }} name="ST01" />);
    expect(screen.getByText("7.5462° S, 100.4368° E")).toBeTruthy();
    expect(screen.getByText("2,410 m")).toBeTruthy();
    expect(screen.getByText(/^1\.\d km SW of the summit of Volcano 1$/)).toBeTruthy();
    expect(screen.getByRole("group", { name: /Map of ST01.*SW of the summit/ })).toBeTruthy();
  });
  it("says the location is restricted, and draws no map, for a redacted placement", () => {
    render(<LocationPanel doc={doc} target={{ type: "site", id: "st02" }} name="ST02" />);
    expect(screen.getByText("Location restricted")).toBeTruthy();
    expect(screen.queryByRole("group", { name: /Map/ })).toBeNull();
  });
});
