import { describe, expect, it } from "vitest";
import { ManifestError, parseManifest } from "./manifest";

const base = {
  manifestVersion: 1,
  id: "tilt-viewer",
  name: "Tilt viewer",
  version: "1.0.0",
  category: "streams",
  entry: "index.html",
  integrity: "sha256-" + "A".repeat(43) + "=",
  permissions: ["fdsnws.streams.read"],
};

describe("parseManifest", () => {
  it("resolves the entry against the manifest URL", () => {
    const m = parseManifest(base, "https://apps.example.org/tilt/manifest.json", "https://console.example.org");
    expect(m.entry).toBe("https://apps.example.org/tilt/index.html");
    expect(m.description).toBe("");
  });

  it("accepts only platform permissions, once each", () => {
    expect(parseManifest(base, "https://a.example/m.json", "https://c.example").permissions).toEqual(["fdsnws.streams.read"]);
    for (const permissions of [["admin"], ["read:ST01"], ["fdsnws.streams.read", "fdsnws.streams.read"]]) {
      expect(() => parseManifest({ ...base, permissions }, "https://a.example/m.json", "https://c.example")).toThrow(ManifestError);
    }
  });

  it("refuses plain http outside localhost", () => {
    expect(() => parseManifest(base, "http://apps.example.org/m.json", "https://c.example")).toThrow(/https/);
    expect(parseManifest(base, "http://localhost:5174/m.json", "https://c.example").entry).toBe("http://localhost:5174/index.html");
  });

  it("refuses unknown categories and bad ids", () => {
    expect(() => parseManifest({ ...base, category: "games" }, "https://a.example/m.json", "https://c.example")).toThrow(ManifestError);
    expect(() => parseManifest({ ...base, id: "Bad Id" }, "https://a.example/m.json", "https://c.example")).toThrow(ManifestError);
  });
});
