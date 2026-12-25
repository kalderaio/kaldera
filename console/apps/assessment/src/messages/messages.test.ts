import { describe, expect, it } from "vitest";
import { AREAS } from "./index";

describe("assessment messages", () => {
  it("no key is defined by two areas", () => {
    const seen = new Map<string, string>();
    const clashes: string[] = [];
    for (const [area, m] of Object.entries(AREAS)) {
      for (const k of Object.keys(m.en)) {
        if (seen.has(k)) clashes.push(`${k}: ${seen.get(k)} and ${area}`);
        else seen.set(k, area);
      }
    }
    expect(clashes).toEqual([]);
  });

  it("every area has the same keys in English and Indonesian", () => {
    for (const m of Object.values(AREAS)) expect(Object.keys(m.id).sort()).toEqual(Object.keys(m.en).sort());
  });
});
