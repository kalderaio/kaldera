import type { ReactNode } from "react";
import type { Block, Report, ReportDocument } from "../api/schemas";
import { NoData, ordered } from "./Figures";
import { docNumber, WORDS } from "./words";

type Cell = string | number;

export function DocTable({ block, doc, report }: { block: Block; doc: ReportDocument; report: Report }) {
  const w = WORDS[doc.language];
  const s = report.data;
  const n = (v: number | null, digits = 0) => (v === null ? "–" : docNumber(v, doc.language, digits));
  if (!s) return <NoData text={w.noData} />;
  if (block.show === "quakes") {
    const q = s.seismicity;
    if (q.status !== "ok") return <NoData text={w.noData} />;
    const prev = doc.previous;
    const codes = ordered([...new Set([...Object.keys(q.totals), ...Object.keys(prev ?? {})])].filter((c) => q.totals[c] || prev?.[c]), doc);
    const rows: Cell[][] = codes.map((c) => [c, doc.type_names[c] ?? "", n(q.totals[c] ?? 0), prev ? n(prev[c] ?? 0) : "–"]);
    const before = prev ? n(Object.values(prev).reduce((a, b) => a + b, 0)) : "–";
    return <Grid head={[w.type, w.name, w.now, w.before]} left={2} rows={rows} foot={[w.total, "", n(q.events), before]} />;
  }
  if (block.show === "flows") {
    const o = s.observations;
    if (!o.entries || !o.by_place.length) return <NoData text={w.noData} />;
    return <Grid head={[w.kind, w.toward, w.count, w.runout]} left={2} rows={o.by_place.map((p) => [w.kinds[p.kind], p.place || w.dirs[p.direction], n(p.count), n(p.max_runout_m)])} />;
  }
  if (block.show === "rain") {
    if (s.lahar.status !== "ok" || !s.lahar.rain.length) return <NoData text={w.noData} />;
    return <Grid head={[w.river, w.rain]} left={1} rows={s.lahar.rain.map((r) => [r.display_name || r.river, n(r.total_mm, 1)])} />;
  }
  const lines = (block.lines ?? []).flatMap((id) => doc.lines.filter((l) => l.id === id));
  if (!lines.length) return <NoData text={w.noData} />;
  return (
    <Grid
      head={[w.line, w.min, w.max, w.change]}
      left={1}
      rows={lines.map((l) => [l.title || l.id, ...(["min", "max", "change"] as const).map((k) => doc.values[`line.${l.id}.${k}`] ?? "–")])}
    />
  );
}

function Grid({ head, rows, foot, left }: { head: string[]; rows: Cell[][]; foot?: Cell[]; left: number }) {
  const at = (i: number) => `static! border border-[#9aa1b0] px-2 py-1 ${i < left ? "text-start" : "text-end tabular-nums"}`;
  const line = (cells: Cell[], strong = false): ReactNode => cells.map((c, i) => <td key={i} className={`${at(i)} ${strong ? "font-semibold" : ""}`}>{c}</td>);
  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse text-[0.9em]">
        <thead>
          <tr>{head.map((h, i) => <th key={i} scope="col" className={`${at(i)} bg-surface-2! font-semibold`}>{h}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map((r, i) => <tr key={i} className="break-inside-avoid">{line(r)}</tr>)}
          {foot && <tr>{line(foot, true)}</tr>}
        </tbody>
      </table>
    </div>
  );
}
