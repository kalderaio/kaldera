import { describe, expect, it } from "vitest";
import { allAppsGranted, appGranted, pathAlwaysAllowed } from "./appAccess";

describe("appGranted", () => {
  it("grants every app when the list holds *", () => {
    expect(appGranted("network", { apps: ["*"] })).toBe(true);
    expect(allAppsGranted({ apps: ["picker", "*"] })).toBe(true);
  });

  it("allows apps while the grant is not known", () => {
    expect(appGranted("network", null)).toBe(true);
    expect(appGranted("network", undefined)).toBe(true);
  });

  it("grants only the listed apps and the ones always allowed", () => {
    const g = { apps: ["picker"] };
    expect(appGranted("picker", g)).toBe(true);
    expect(appGranted("network", g)).toBe(false);
    expect(appGranted("help", g)).toBe(true);
    expect(allAppsGranted(g)).toBe(false);
  });

  it("an empty list leaves only the apps always allowed", () => {
    expect(appGranted("picker", { apps: [] })).toBe(false);
    expect(appGranted("help", { apps: [] })).toBe(true);
    expect(allAppsGranted({ apps: [] })).toBe(false);
  });

  it("always allows the profile and sign-in pages", () => {
    expect(pathAlwaysAllowed("/access/profile")).toBe(true);
    expect(pathAlwaysAllowed("/sign-in")).toBe(true);
    expect(pathAlwaysAllowed("/access/users")).toBe(false);
    expect(pathAlwaysAllowed("/access/profiles")).toBe(false);
  });
});
