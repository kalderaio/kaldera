import { describe, expect, it } from "vitest";
import { MAX_PER_COLUMN, layoutSections, type Group } from "./serviceColumns";

const group = (key: string, n: number): Group<string> => ({ key, label: key, items: Array.from({ length: n }, (_, i) => `${key}${i}`) });
const layers = [group("field", 3), group("acq", 4), group("streams", 5), group("data", 0), group("apps", 18), group("platform", 8)];

describe("layoutSections", () => {
  it("keeps every layer as one section, in order, and drops empty ones", () => {
    expect(layoutSections(layers, 4).map((s) => s.key)).toEqual(["field", "acq", "streams", "apps", "platform"]);
  });

  it("caps items per column and spans more columns for long layers", () => {
    const byKey = Object.fromEntries(layoutSections(layers, 4).map((s) => [s.key, s]));
    expect(byKey.field).toMatchObject({ span: 1, rows: 3 });
    expect(byKey.acq).toMatchObject({ span: 1, rows: 4 });
    expect(byKey.streams).toMatchObject({ span: 2, rows: 3 });
    expect(byKey.platform).toMatchObject({ span: 2, rows: 4 });
    expect(byKey.apps).toMatchObject({ span: 4, rows: 5 });
    for (const s of Object.values(byKey)) expect(s.rows).toBeLessThanOrEqual(Math.max(MAX_PER_COLUMN, Math.ceil(s.items.length / 4)));
  });

  it("never spans more columns than the grid has", () => {
    for (const n of [1, 2, 4]) for (const s of layoutSections(layers, n)) expect(s.span).toBeLessThanOrEqual(n);
    expect(layoutSections(layers, 1).every((s) => s.rows === s.items.length)).toBe(true);
  });
});
