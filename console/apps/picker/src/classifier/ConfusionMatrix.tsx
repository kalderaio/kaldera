/** A type-against-type matrix: each cell shaded by its share of the row, the diagonal outlined. */
import { typeInfo, type EventType } from "../api";
import { percent } from "../picker/SuggestionCard";
import { rowShare } from "./agreement";

export function ConfusionMatrix({
  rows,
  cols,
  counts,
  types,
  locale,
  label,
  corner,
  cellTitle,
}: {
  rows: string[];
  cols: string[];
  counts: number[][];
  types: EventType[] | undefined;
  locale: string;
  label: string;
  corner: string;
  cellTitle: (row: string, col: string, count: number, pct: string) => string;
}) {
  const head = (code: string) => {
    const info = typeInfo(types, code, locale);
    return (
      <span className="inline-flex items-center gap-1" title={info.name}>
        <span aria-hidden className="size-2 shrink-0 rounded-full" style={{ backgroundColor: info.color }} />
        {code}
      </span>
    );
  };
  return (
    <table aria-label={label} className="border-separate border-spacing-0.5 text-xs">
      <thead>
        <tr>
          <th scope="col" className="px-2 py-1 text-start align-bottom font-medium text-fg-muted">
            {corner}
          </th>
          {cols.map((c) => (
            <th key={c} scope="col" className="min-w-12 px-1.5 py-1 text-center font-semibold text-fg">{head(c)}</th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((r, i) => (
          <tr key={r}>
            <th scope="row" className="whitespace-nowrap px-2 py-1 text-start font-semibold text-fg">{head(r)}</th>
            {cols.map((c, j) => {
              const n = counts[i]?.[j] ?? 0;
              const share = rowShare({ counts }, i, j);
              const strong = share >= 0.5;
              return (
                <td
                  key={c}
                  title={cellTitle(r, c, n, percent(share))}
                  className={`h-10 min-w-12 rounded-md text-center tabular-nums ${r === c ? "ring-1 ring-inset ring-fg/30" : ""} ${strong ? "font-semibold text-accent-fg" : n ? "text-fg" : "text-fg-subtle"}`}
                  style={{ backgroundColor: n ? `color-mix(in srgb, var(--c-accent) ${Math.round(12 + share * 88)}%, transparent)` : "var(--c-surface-2)" }}
                >
                  {n || "·"}
                </td>
              );
            })}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
