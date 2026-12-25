import { describe, expect, it } from "vitest";
import { rank, type SearchField } from "./search";

const f = (text: string, weight = 1): SearchField => ({ text, weight, loose: true });
const find = (q: string, items: Record<string, SearchField[]>) => rank(Object.keys(items), q, (k) => items[k]!);

describe("rank", () => {
  it("puts whole and first-word matches before matches inside a word", () => {
    expect(find("log", { catalog: [f("Catalog")], obslog: [f("Observation log")], logs: [f("Logs")], log: [f("Log")] })).toEqual(["log", "logs", "obslog", "catalog"]);
  });

  it("needs every word of the query, in any order and any field", () => {
    const items = { users: [f("Users", 0.95), f("Identity & access", 0.6)], groups: [f("Groups", 0.95), f("Identity & access", 0.6)] };
    expect(find("access users", items)).toEqual(["users"]);
    expect(find("access lahar", items)).toEqual([]);
  });

  it("ignores case and accents", () => expect(find("CRATERE", { a: [f("Cratère")] })).toEqual(["a"]));

  it("forgives typos only when nothing matches as typed", () => {
    expect(find("acess", { access: [f("Access")], alarms: [f("Alarms")] })).toEqual(["access"]);
    expect(find("tehrmal", { thermal: [f("Thermal")] })).toEqual(["thermal"]);
    expect(find("deformasion", { deformation: [f("Deformation")] })).toEqual(["deformation"]);
    expect(find("alarm", { alarms: [f("Alarms")], alert: [f("Alarn")] })).toEqual(["alarms"]);
  });

  it("does not guess at short words", () => expect(find("iam", { ham: [f("Ham")], ian: [f("Ian")] })).toEqual([]));
  it("finds nothing for an empty or punctuation-only query", () => {
    expect(find("  ", { a: [f("A")] })).toEqual([]);
    expect(find("&", { a: [f("A & B")] })).toEqual([]);
  });
});
