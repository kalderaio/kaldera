import { describe, expect, it } from "vitest";
import { PLATFORM_NAME } from "@kalderaio/sdk";
import { creationPlaces } from "./create";

describe("creationPlaces", () => {
  it("asks about the platform, each volcano and each site", () => {
    const doc = {
      volcanoes: [{ name: "//registry.kaldera.io/volcanoes/v1" }],
      sites: [{ id: "post-a", name: "" }, { id: "post-b", name: "//registry.kaldera.io/sites/post-b" }],
    };
    expect(creationPlaces(doc as never)).toEqual([
      PLATFORM_NAME,
      "//registry.kaldera.io/volcanoes/v1",
      "//registry.kaldera.io/sites/post-a",
      "//registry.kaldera.io/sites/post-b",
    ]);
  });

  it("is the platform alone before the network is known", () => {
    expect(creationPlaces(undefined)).toEqual([PLATFORM_NAME]);
  });
});
