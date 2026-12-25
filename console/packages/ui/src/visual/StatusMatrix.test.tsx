import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { setLocale } from "@openkaldera/i18n";
import { StatusMatrix } from "./StatusMatrix";

afterEach(cleanup);

const matrix = (n: number) => (
  <StatusMatrix
    label="Streams"
    rowHeader="Station"
    rows={Array.from({ length: n }, (_, i) => ({ key: `ST${i}`, label: `ST${i}` }))}
    columns={[{ key: "HHZ", label: "HHZ" }]}
    emptyLabel={(r, c) => `${r} ${c}`}
    cell={(row) => ({ parts: [{ key: "a", status: row === "ST42" ? "stopped" : "ok" }], label: row })}
  />
);

describe("StatusMatrix with many stations", () => {
  it("finds a station by name and shows only those with problems", () => {
    setLocale("en");
    render(matrix(100));
    expect(screen.getAllByRole("rowheader")).toHaveLength(100);
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "ST9" } });
    expect(screen.getAllByRole("rowheader")).toHaveLength(11);
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "" } });
    fireEvent.click(screen.getByRole("checkbox", { name: "Problems only" }));
    expect(screen.getAllByRole("rowheader").map((r) => r.textContent)).toEqual(["ST42"]);
  });

  it("has no search for a few", () => {
    render(matrix(5));
    expect(screen.queryByRole("searchbox")).toBeNull();
  });
});
