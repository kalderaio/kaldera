import { describe, expect, it } from "vitest";
import { assistantMessages } from "./messages";

const placeholders = (s: string) => [...s.matchAll(/\{(\w+)[,}]/g)].map((m) => m[1]).sort();

describe("assistant messages", () => {
  it("has every key in both languages, none empty, with the same placeholders", () => {
    const en = assistantMessages.en as Record<string, string>;
    const id = assistantMessages.id as Record<string, string>;
    expect(Object.keys(id).sort()).toEqual(Object.keys(en).sort());
    for (const k of Object.keys(en)) {
      expect(en[k]!.trim(), k).not.toBe("");
      expect(id[k]!.trim(), k).not.toBe("");
      expect(placeholders(id[k]!), k).toEqual(placeholders(en[k]!));
    }
  });
});
