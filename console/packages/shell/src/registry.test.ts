import { describe, expect, it } from "vitest";
import { defineApp, defineMessages, type AppDefinition, type AppManifest } from "@openkaldera/app-sdk";
import { AppRegistry, RegistryError } from "./registry";
import { breadcrumbsFor } from "./Console";

const msgs = (name: string, description: string) =>
  defineMessages(`test.${name}.${Math.random()}`, { en: { appName: name, appDescription: description || name }, id: { appName: name, appDescription: description || name } });


const app = (over: Partial<AppDefinition> = {}): AppDefinition =>
  defineApp({
    id: "stations",
    messages: msgs("Stations", "Field stations"),
    category: "acquisition",
    layer: "acquisition",
    version: "1.0.0",
    routes: [{ path: "", element: null }],
    navigation: [{ text: "All", path: "" }, { text: "Settings", path: "settings" }],
    ...over,
  });

const manifest = (over: Partial<AppManifest> = {}): AppManifest => ({
  manifestVersion: 1,
  id: "tilt-viewer",
  name: "Tilt viewer",
  description: "",
  version: "1.0.0",
  category: "streams",
  entry: "https://apps.example.org/tilt/index.html",
  integrity: "sha256-" + "A".repeat(43) + "=",
  permissions: [],
  keywords: [],
  manifestUrl: "https://apps.example.org/tilt/manifest.json",
  ...over,
});

describe("AppRegistry", () => {
  it("registers built-in apps at /<id> and external apps under /ext", () => {
    const r = new AppRegistry([app()], [manifest()]);
    expect(r.find("stations")?.summary.basePath).toBe("/stations");
    expect(r.find("tilt-viewer")?.summary.basePath).toBe("/ext/tilt-viewer");
    expect(r.find("tilt-viewer")?.kind).toBe("external");
  });

  it("refuses duplicate ids, reserved paths and bad categories in built-in apps", () => {
    expect(() => new AppRegistry([app(), app()])).toThrow(RegistryError);
    expect(() => new AppRegistry([app({ id: "ext" })])).toThrow(/not allowed/);
    expect(() => new AppRegistry([app({ basePath: "/sign-in" })])).toThrow(/not allowed/);
    expect(() => new AppRegistry([app({ category: "games" as never })])).toThrow(/category/);
    expect(() => new AppRegistry([app({ routes: [] })])).toThrow(/no routes/);
    expect(() => new AppRegistry([app({ id: "aa", basePath: "/xx" }), app({ id: "bb", basePath: "/xx" })])).toThrow(/twice/);
  });

  it("skips an installed app whose id collides, and reports it instead of failing", () => {
    const r = new AppRegistry([app()], [manifest({ id: "stations" })]);
    expect(r.apps).toHaveLength(1);
    expect(r.find("stations")?.kind).toBe("builtin");
    expect(r.problems[0]).toMatch(/stations/);
  });

  it("finds the app that owns a path by the longest base path", () => {
    const r = new AppRegistry([app(), app({ id: "stationsx", messages: msgs("X", "") })]);
    expect(r.findByPath("/stations/ST01")?.summary.id).toBe("stations");
    expect(r.findByPath("/stationsx")?.summary.id).toBe("stationsx");
    expect(r.findByPath("/nope")).toBeUndefined();
    expect(r.findByPath("/")).toBeUndefined();
  });

  it("groups apps by category in layer order and leaves empty categories out", () => {
    const r = new AppRegistry([app(), app({ id: "net", messages: msgs("Network", ""), category: "field-infrastructure", layer: "field-infrastructure" })]);
    expect(r.byCategory().map((g) => g.label)).toEqual(["Field infrastructure", "Acquisition"]);
  });
});

describe("breadcrumbsFor", () => {
  const r = new AppRegistry([app()]);
  it("adds the app, the navigation entry and a detail segment", () => {
    expect(breadcrumbsFor("/stations", r.find("stations")).map((c) => c.text)).toEqual(["Console home", "Stations"]);
    expect(breadcrumbsFor("/stations/settings", r.find("stations")).map((c) => c.text)).toEqual(["Console home", "Stations", "Settings"]);
    expect(breadcrumbsFor("/stations/STN01%201", r.find("stations")).map((c) => c.text)).toEqual(["Console home", "Stations", "STN01 1"]);
  });
  it("names a detail page by the title it gave, not its id", () => {
    expect(breadcrumbsFor("/stations/site-st01", r.find("stations"), "ST01 · Summit west").map((c) => c.text)).toEqual(["Console home", "Stations", "ST01 · Summit west"]);
  });
});
