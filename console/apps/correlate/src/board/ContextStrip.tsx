import { ALERT_LEVELS, type AlertLevel } from "@openkaldera/registry";
import type { ReactNode } from "react";
import type { Context } from "../api/data";
import type { Grid } from "../model/grid";
import type { Mark, Note } from "../model/spec";
import { dayText, useCT, type CT } from "../text";
import { LEFT, RIGHT, timeTicks, xAt, xOf } from "./plot";

const ROW = 18;

type Item = { key: string; from: number; to: number | null; text: string; draw: "band" | "dot"; color: string; label?: string; ink?: string };

function rowsOf(t: CT, grid: Grid, context: Context | null, marks: Mark[], notes: Note[]): { key: string; label: string; items: Item[] }[] {
  const first = grid.edges[0]!;
  const last = grid.edges[grid.n]!;
  const zone = grid.zone;
  const seen = (from: number, to: number) => from < last && to > first;
  const rows: { key: string; label: string; items: Item[] }[] = [];
  if (context && marks.includes("levels"))
    rows.push({
      key: "levels", label: t("row_levels"),
      items: context.levels
        .map((l, i) => ({ ...l, to: context.levels[i + 1]?.at ?? last }))
        .filter((l) => seen(l.at, l.to) && l.level in ALERT_LEVELS)
        .map((l) => {
          const level = ALERT_LEVELS[l.level as AlertLevel];
          return { key: `l${l.at}`, from: l.at, to: l.to, draw: "band" as const, color: level.color, label: level.name, ink: l.level === "waspada" || l.level === "siaga" ? "#121735" : "#ffffff", text: t("levelAt", { level: level.name, day: dayText(l.at, zone) }) };
        }),
    });
  if (context && marks.includes("eruptions"))
    rows.push({
      key: "eruptions", label: t("row_eruptions"),
      items: context.eruptions
        .filter((e) => seen(e.from, e.to ?? last))
        .map((e) => ({ key: e.id, from: e.from, to: e.to ?? last, draw: "band", color: "var(--c-bad)", text: [e.to ? t("eruptionAt", { from: dayText(e.from, zone), to: dayText(e.to, zone) }) : t("eruptionOpen", { from: dayText(e.from, zone) }), e.note].filter(Boolean).join(". ") })),
    });
  if (context && marks.includes("observations"))
    rows.push({
      key: "observations", label: t("row_observations"),
      items: context.observations
        .filter((o) => seen(o.at, o.at + 1))
        .map((o) => {
          const what = o.kinds.map((k) => t(`act_${k as "rockfall"}`)).join(", ");
          return { key: o.id, from: o.at, to: null, draw: "dot", color: o.kinds.includes("pyroclastic_flow") ? "var(--c-bad)" : "var(--c-fg-muted)", text: t("seenAt", { day: dayText(o.at, zone), what: o.runout ? t("seenRunout", { what, m: o.runout }) : what }) };
        }),
    });
  if (context && marks.includes("maintenance"))
    rows.push({
      key: "maintenance", label: t("row_maintenance"),
      items: context.maintenance.filter((m) => seen(m.at, m.at + 1)).map((m) => ({ key: m.id, from: m.at, to: null, draw: "dot", color: "var(--c-info)", text: t("visitAt", { day: dayText(m.at, zone), station: m.station, title: m.title }) })),
    });
  if (notes.length)
    rows.push({
      key: "notes", label: t("row_notes"),
      items: notes
        .map((n, i) => ({ n, i, from: Date.parse(n.from) / 1000, to: Date.parse(n.to) / 1000 }))
        .filter((x) => seen(x.from, x.to))
        .map(({ n, i, from, to }) => ({ key: n.id, from, to, draw: "band", color: "var(--c-accent)", ink: "var(--c-accent-fg)", label: String(i + 1), text: `${t("noteOne", { n: i + 1 })}: ${n.text}` })),
    });
  return rows;
}

/** What happened, over the lanes and on their axis, with the time labels under it. */
export function ContextStrip({ grid, width, context, marks, notes, children }: { grid: Grid; width: number; context: Context | null; marks: Mark[]; notes: Note[]; children?: ReactNode }) {
  const t = useCT();
  const rows = rowsOf(t, grid, context, marks, notes);
  const height = rows.length * ROW + 20;
  if (width === 0) return null;
  const cut = (s: string, w: number) => (s.length * 7 + 8 <= w ? s : "");
  return (
    <div className="relative">
      <svg aria-hidden width={width} height={height} className="block">
        {rows.map((r, k) => (
          <g key={r.key} transform={`translate(0 ${k * ROW})`}>
            <text x={LEFT - 8} y={13} textAnchor="end" className="fill-fg-muted text-[12px]">
              {r.label}
            </text>
            <line x1={LEFT} x2={width - RIGHT} y1={ROW - 0.5} y2={ROW - 0.5} stroke="var(--c-line)" />
            {r.items.map((i) => {
              const a = xAt(width, grid, i.from);
              if (i.draw === "dot")
                return (
                  <circle key={i.key} cx={a} cy={9} r={3.5} fill={i.color} stroke="var(--c-surface)">
                    <title>{i.text}</title>
                  </circle>
                );
              const w = Math.max(3, xAt(width, grid, i.to!) - a - 1);
              return (
                <g key={i.key}>
                  <title>{i.text}</title>
                  <rect x={a} y={2} width={w} height={14} rx={2} fill={i.color} />
                  {i.label && (
                    <text x={a + 5} y={13} fill={i.ink} className="text-[12px] font-medium">
                      {cut(i.label, w)}
                    </text>
                  )}
                </g>
              );
            })}
          </g>
        ))}
        {timeTicks(grid, width).map((k) => {
          const x = xOf(width, grid.n, k.at);
          return (
            <g key={k.at}>
              <line x1={x} x2={x} y1={height - 20} y2={height - 15} stroke="var(--c-fg-subtle)" />
              {x + 48 < width && (
                <text x={x + 3} y={height - 5} className="fill-fg-muted text-[12px] tabular-nums">
                  {k.label}
                </text>
              )}
            </g>
          );
        })}
      </svg>
      <ul className="sr-only">
        {rows.flatMap((r) => r.items.map((i) => <li key={`${r.key}${i.key}`}>{i.text}</li>))}
      </ul>
      {children}
    </div>
  );
}
