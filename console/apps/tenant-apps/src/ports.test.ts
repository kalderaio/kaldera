import { describe, expect, it } from "vitest";
import { specText } from "./ports";

describe("specText", () => {
  it("writes a spec as key and value pairs", () => {
    expect(specText({ location: "RS", channel: "UXZ" })).toBe("location RS, channel UXZ");
    expect(specText({ channels: ["tilt-x", "tilt-y"] })).toBe("channels tilt-x, tilt-y");
    expect(specText({ network: true, port: 8113 })).toBe("network, port 8113");
    expect(specText({})).toBe("");
  });
});
