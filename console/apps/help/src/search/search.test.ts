import { describe, expect, it } from "vitest";
import { normalise, search, type Entry } from "./index";

const E: Entry[] = [
  { kind: "event", id: "ROCKFALL", title: "Rockfall", keywords: "guguran", body: "Lava blocks falling from the dome.", path: "/help/events/ROCKFALL" },
  { kind: "guide", id: "pick", title: "Pick a new event", body: "Drag across the event, press P on the first arrival.", path: "/help/guides/pick" },
  { kind: "term", id: "dome", title: "Dome", body: "A mound of viscous lava over the vent.", path: "/help/glossary#dome" },
];

describe("help search", () => {
  it("ranks title matches first and needs every word", () => {
    expect(search(E, "dome").map((h) => h.entry.id)).toEqual(["dome", "ROCKFALL"]);
    expect(search(E, "lava dome").map((h) => h.entry.id)).toEqual(["dome", "ROCKFALL"]);
    expect(search(E, "dome arrival")).toEqual([]);
  });

  it("matches keywords, word starts only, ignoring case and accents", () => {
    expect(search(E, "Guguran")[0]!.entry.id).toBe("ROCKFALL");
    expect(search(E, "ome")).toEqual([]); // not a word start
    expect(normalise("Éruption")).toBe("eruption");
  });

  it("gives a snippet around a body match", () => {
    const h = search(E, "arrival")[0]!;
    expect(h.entry.id).toBe("pick");
    expect(h.snippet).toContain("first arrival");
  });

  it("an empty query finds nothing", () => {
    expect(search(E, "  ")).toEqual([]);
  });
});
