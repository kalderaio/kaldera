import { offsetAt, type Grid } from "../model/grid";
import { allSeries, type Spec } from "../model/spec";
import type { Binned } from "../api/data";
import type { Names } from "./names";

/** A moment with the volcano's own offset: 2026-05-01T00:00:00+07:00. */
export function isoLocal(t: number, zone: string): string {
  const off = Math.round(offsetAt(t, zone) / 60);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${new Date((t + off * 60) * 1000).toISOString().slice(0, 19)}${off < 0 ? "-" : "+"}${two(Math.floor(Math.abs(off) / 60))}:${two(Math.abs(off) % 60)}`;
}

const cell = (v: string) => {
  // A spreadsheet runs a cell that starts like a formula.
  const s = /^[=+\-@]/.test(v) ? `'${v}` : v;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** What the lanes show, a row for each step. Nothing measured is an empty cell; shifts are not applied. */
export function boardCsv(spec: Spec, grid: Grid, binned: Map<string, Binned>, names: Names, time: string): string {
  const list = allSeries(spec);
  const head = [time, ...list.map((s) => [names.full({ ...s, shift: 0 }), names.unit(s) && `(${names.unit(s)})`].filter(Boolean).join(" "))].map(cell);
  const rows = Array.from({ length: grid.n }, (_, i) => [
    isoLocal(grid.edges[i]!, grid.zone),
    ...list.map((s) => {
      const v = binned.get(s.id)?.values[i] ?? NaN;
      return Number.isNaN(v) ? "" : String(Number(v.toPrecision(8)));
    }),
  ]);
  return [head, ...rows].map((r) => r.join(",")).join("\n") + "\n";
}

export function saveText(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
