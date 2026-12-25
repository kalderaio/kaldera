import { describe, expect, it } from "vitest";
import { PLATFORM_NAME } from "@openkaldera/sdk";
import { creationPlaces } from "./create";

describe("creationPlaces", () => {
  it("asks about the platform, each volcano and each site", () => {
    const doc = {
      volcanoes: [{ name: "//registry.openkaldera.org/volcanoes/v1" }],
      sites: [{ id: "post-a", name: "" }, { id: "post-b", name: "//registry.openkaldera.org/sites/post-b" }],
    };
    expect(creationPlaces(doc as never)).toEqual([
      PLATFORM_NAME,
      "//registry.openkaldera.org/volcanoes/v1",
      "//registry.openkaldera.org/sites/post-a",
      "//registry.openkaldera.org/sites/post-b",
    ]);
  });

  it("is the platform alone before the network is known", () => {
    expect(creationPlaces(undefined)).toEqual([PLATFORM_NAME]);
  });
});
