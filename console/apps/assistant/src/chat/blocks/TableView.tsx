import { useMemo } from "react";
import { Link } from "react-router";
import { DataTable, type Column as TableColumn } from "@openkaldera/ui";
import type { Column } from "../../contract_gen";
import { consoleRoute } from "../Answer";
import { cellText, num, seconds, type Row } from "./rows";

type Item = { i: number; r: Row };

/** Rows in the console's data table, compact, each cell formatted by its column; links only to console routes. */
export function RowsTable({ label, columns, rows, pageSize = 10 }: { label: string; columns: Column[]; rows: Row[]; pageSize?: number }) {
  const items = useMemo(() => rows.map((r, i) => ({ i, r })), [rows]);
  const cols = useMemo<TableColumn<Item>[]>(
    () =>
      columns.map((c) => {
        const numeric = c.format === "number" || (c.format === undefined && rows.length > 0 && rows.every((r) => r[c.key] === null || r[c.key] === undefined || typeof r[c.key] === "number"));
        return {
          id: c.key,
          header: c.unit ? `${c.label} (${c.unit})` : c.label,
          align: numeric ? "right" : "left",
          sortValue: (it: Item) => (c.format === "time" ? (seconds(it.r[c.key]) ?? 0) : numeric ? (num(it.r[c.key]) ?? -Infinity) : String(it.r[c.key] ?? "")),
          cell: (it: Item) => {
            const v = it.r[c.key];
            const text = cellText(v, c.format);
            const to = c.format === "link" && typeof v === "string" ? consoleRoute(v) : null;
            if (to)
              return (
                <Link to={to} className="text-link hover:underline focus-visible:outline-2 focus-visible:outline-accent">
                  {text}
                </Link>
              );
            return <span className={c.format === "time" ? "whitespace-nowrap" : undefined}>{text}</span>;
          },
        };
      }),
    [columns, rows],
  );
  return <DataTable label={label} items={items} columns={cols} trackBy={(it) => String(it.i)} pageSize={pageSize} />;
}
