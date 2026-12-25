import { describe, expect, it } from "vitest";
import { applyCollection, type Column } from "./table";

type Row = { id: string; name: string; size: number };
const rows: Row[] = [
  { id: "a", name: "Mercury", size: 30 },
  { id: "b", name: "Summer", size: 10 },
  { id: "c", name: "Alpha", size: 20 },
  { id: "d", name: "Meridian", size: 5 },
];
const columns: Column<Row>[] = [
  { id: "name", header: "Name", cell: (r) => r.name, sortValue: (r) => r.name },
  { id: "size", header: "Size", cell: (r) => r.size, sortValue: (r) => r.size },
];

describe("applyCollection", () => {
  it("filters on text, case-insensitive", () => {
    const r = applyCollection(rows, { filterText: "mer", sort: null, columns, page: 1, pageSize: 10 });
    expect(r.items.map((x) => x.id)).toEqual(["a", "b", "d"]); // Summer contains "mer" too
    expect(r.filteredCount).toBe(3);
  });

  it("sorts numbers and text in both directions", () => {
    expect(applyCollection(rows, { filterText: "", sort: { columnId: "size", descending: false }, columns, page: 1, pageSize: 10 }).items.map((x) => x.size)).toEqual([5, 10, 20, 30]);
    expect(applyCollection(rows, { filterText: "", sort: { columnId: "name", descending: true }, columns, page: 1, pageSize: 10 }).items[0]!.name).toBe("Summer");
  });

  it("paginates and clamps the page", () => {
    const r = applyCollection(rows, { filterText: "", sort: null, columns, page: 9, pageSize: 3 });
    expect(r.pageCount).toBe(2);
    expect(r.page).toBe(2);
    expect(r.items).toHaveLength(1);
  });
});
