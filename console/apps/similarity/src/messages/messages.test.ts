import { describe, expect, it } from "vitest";
import { en } from "./en";
import { id } from "./id";

const params = (s: string) => [...s.matchAll(/\{(\w+)\s*[,}]/g)].map((m) => m[1]).sort();

describe("similarity messages", () => {
  it("has the same keys and the same parameters in English and Indonesian", () => {
    expect(Object.keys(id).sort()).toEqual(Object.keys(en).sort());
    for (const k of Object.keys(en) as (keyof typeof en)[]) expect([k, ...new Set(params(id[k]))]).toEqual([k, ...new Set(params(en[k]))]);
  });
});
