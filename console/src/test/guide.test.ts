import { describe, expect, it } from "vitest";
import { FIRST_PARTY_APPS } from "../apps";

describe("help topics", () => {
  it.each(FIRST_PARTY_APPS.filter((a) => a.help?.topics).map((a) => [a.id, a] as const))("%s: every topic's texts and pages exist", (_, a) => {
    const routes = a.routes.map((r) => r.path);
    for (const tp of a.help!.topics!) {
      expect(Object.keys(a.messages.en)).toEqual(expect.arrayContaining([tp.title, tp.body]));
      for (const p of tp.pages ?? []) expect(routes).toContain(p);
    }
  });
});
