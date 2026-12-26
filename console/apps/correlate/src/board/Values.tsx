import { Pager, usePaged } from "@openkaldera/ui";
import type { Binned } from "../api/data";
import { valueText } from "../api/sources";
import type { Grid } from "../model/grid";
import { allSeries, type Spec } from "../model/spec";
import { binText, useCT } from "../text";
import type { Names } from "./names";

/** The numbers behind the lanes, newest first. */
export function Values({ spec, grid, binned, names }: { spec: Spec; grid: Grid; binned: Map<string, Binned>; names: Names }) {
  const t = useCT();
  const list = allSeries(spec);
  const { rows, pager } = usePaged(Array.from({ length: grid.n }, (_, i) => grid.n - 1 - i), `${grid.edges[0]} ${grid.step}`);
  return (
    <>
      <div className="overflow-x-auto" tabIndex={0} role="region" aria-label={t("table")}>
        <table className="w-full text-start text-xs tabular-nums">
          <thead>
            <tr className="border-b border-line text-fg-muted">
              <th scope="col" className="whitespace-nowrap py-1 pe-4 text-start font-medium">{t("time")}</th>
              {list.map((s) => (
                <th key={s.id} scope="col" className="min-w-24 py-1 pe-4 text-end align-bottom font-medium">
                  {names.full({ ...s, shift: 0 })} {names.unit(s) && `(${names.unit(s)})`}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((i) => (
              <tr key={i} className="border-b border-line last:border-b-0">
                <th scope="row" className="whitespace-nowrap py-1 pe-4 text-start font-normal text-fg">{binText(t, grid, i)}</th>
                {list.map((s) => (
                  <td key={s.id} className="py-1 pe-4 text-end text-fg">{valueText(binned.get(s.id)?.values[i] ?? NaN, "")}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Pager {...pager} noun={t("time").toLowerCase()} />
    </>
  );
}
