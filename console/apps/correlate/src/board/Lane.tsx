import { memo, useMemo, useState, type DragEvent } from "react";
import { clsx } from "clsx";
import { ArrowDown, ArrowUp, GitCompareArrows, MoreVertical, Trash2 } from "lucide-react";
import { Button, Menu, type MenuItem } from "@openkaldera/ui";
import type { Binned, Context } from "../api/data";
import { valueText } from "../api/sources";
import type { Grid } from "../model/grid";
import { HEIGHTS, SCALES, type Lane, type Note, type Series } from "../model/spec";
import { useCT } from "../text";
import { colorOf, type Names } from "./names";
import { barPath, laneScale, LEFT, linePath, lonePoints, RIGHT, stepPath, xAt, xOf, type Drawn, type LaneScale } from "./plot";

export const DRAG = "application/x-kaldera-series";

export type LaneActions = {
  edit: (seriesId: string) => void;
  relate: (seriesId: string) => void;
  drop: (seriesId: string, laneId: string) => void;
  change: (laneId: string, change: Partial<Lane>) => void;
  move: (laneId: string, by: 1 | -1) => void;
  remove: (laneId: string) => void;
};

type Props = {
  lane: Lane;
  height: number;
  index: number;
  count: number;
  grid: Grid;
  width: number;
  binned: Map<string, Binned>;
  names: Names;
  context: Context | null;
  marks: { levels: boolean; eruptions: boolean };
  notes: Note[];
  cursor: number | null;
  pair: string[];
  actions: LaneActions;
};

export function LaneRow({ lane, height, index, count, grid, width, binned, names, context, marks, notes, cursor, pair, actions }: Props) {
  const t = useCT();
  const [over, setOver] = useState(false);
  const scale = useMemo(() => laneScale(lane, binned, names.unit, { low: t("low"), high: t("high") }, height), [lane, binned, names, t, height]);
  const states = lane.series.map((s) => [s, binned.get(s.id)] as const);
  const label = t("laneLabel", { n: index + 1, names: lane.series.map(names.full).join("; ") });
  const drag = {
    onDragOver: (e: DragEvent) => {
      if (!e.dataTransfer.types.includes(DRAG)) return;
      e.preventDefault();
      setOver(true);
    },
    onDragLeave: (e: DragEvent<HTMLElement>) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false);
    },
    onDrop: (e: DragEvent) => {
      setOver(false);
      const id = e.dataTransfer.getData(DRAG);
      if (!id) return;
      e.preventDefault();
      actions.drop(id, lane.id);
    },
  };
  const heights = { small: "heightSmall", medium: "heightMedium", large: "heightLarge" } as const;
  const scales = { value: "scaleValue", log: "scaleLog", common: "scaleCommon" } as const;
  const items: MenuItem[] = [
    ...HEIGHTS.map((h) => ({ key: h, label: t(heights[h]), checked: lane.height === h, onSelect: () => actions.change(lane.id, { height: h }) })),
    ...SCALES.map((k, i) => ({ key: k, label: t(scales[k]), checked: scale.kind === k, disabled: scale.forced && k !== "common", rule: i === 0, onSelect: () => actions.change(lane.id, { scale: k }) })),
    { key: "up", label: t("moveUp"), icon: ArrowUp, disabled: index === 0, rule: true, onSelect: () => actions.move(lane.id, -1) },
    { key: "down", label: t("moveDown"), icon: ArrowDown, disabled: index === count - 1, onSelect: () => actions.move(lane.id, 1) },
    { key: "remove", label: t("removeLane"), icon: Trash2, danger: true, rule: true, onSelect: () => actions.remove(lane.id) },
  ];
  return (
    <section aria-label={label} {...drag} className={clsx("group/lane border-b border-line", over && "bg-accent-soft")}>
      <header className="flex min-h-6 items-start gap-1 pe-1 ps-1">
        <ul className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-0.5">
          {states.map(([s, b]) => (
            <SeriesChip key={s.id} series={s} binned={b} names={names} cursor={cursor} related={pair.includes(s.id)} actions={actions} />
          ))}
        </ul>
        <Menu label={t("laneMenu", { n: index + 1 })} items={items} className="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-fg-muted hover:bg-surface-2 hover:text-fg focus-visible:opacity-100 group-hover/lane:opacity-100 aria-expanded:opacity-100 pointer-fine:opacity-0">
          <MoreVertical aria-hidden className="size-4" />
        </Menu>
      </header>
      {scale.forced && <p className="ps-2 text-xs text-fg-muted">{t("scaleForced")}</p>}
      <div className="relative" style={{ height: height }}>
        {width > 0 && <LanePlot scale={scale} height={height} grid={grid} width={width} context={context} marks={marks} notes={notes} label={label} />}
        <Problems states={states} names={names} />
      </div>
    </section>
  );
}

function SeriesChip({ series: s, binned: b, names, cursor, related, actions }: { series: Series; binned: Binned | undefined; names: Names; cursor: number | null; related: boolean; actions: LaneActions }) {
  const t = useCT();
  const name = names.full(s);
  const i = cursor === null ? null : cursor - s.shift;
  const read = (v: Float64Array | null | undefined) => (i === null || !v || i < 0 || i >= v.length ? null : valueText(v[i]!, names.unit(s)));
  const now = read(b?.values);
  const before = read(b?.before);
  return (
    <li className="flex min-w-0 items-center gap-0.5 text-xs">
      <button
        type="button"
        aria-pressed={related}
        aria-label={t("relate", { name })}
        title={t("relate", { name })}
        onClick={() => actions.relate(s.id)}
        className={clsx("inline-flex size-6 shrink-0 items-center justify-center rounded-md hover:bg-surface-2", related ? "bg-accent-soft text-accent" : "text-fg-muted hover:text-fg focus-visible:opacity-100 group-hover/lane:opacity-100 pointer-fine:opacity-0")}
      >
        <GitCompareArrows aria-hidden className="size-3.5" />
      </button>
      <button
        type="button"
        draggable
        onDragStart={(e) => {
          e.dataTransfer.setData(DRAG, s.id);
          e.dataTransfer.effectAllowed = "move";
        }}
        onClick={() => actions.edit(s.id)}
        aria-label={t("seriesButton", { name })}
        title={t("seriesButton", { name })}
        className="flex min-h-6 min-w-0 cursor-grab items-center gap-1.5 rounded-md px-1 text-start text-fg hover:bg-surface-2"
      >
        <SeriesKey series={s} />
        <span className="min-w-0 max-w-72 truncate font-medium">{name}</span>
        {now === null && <span className="shrink-0 text-fg-muted">{names.unit(s)}</span>}
      </button>
      {now !== null && <span className="ms-0.5 whitespace-nowrap tabular-nums text-fg">{now}</span>}
      {before !== null && <span className="ms-1 whitespace-nowrap tabular-nums text-fg-muted">({before})</span>}
    </li>
  );
}

/** The mark a series is drawn with. */
export function SeriesKey({ series: s }: { series: Pick<Series, "style" | "color"> }) {
  return (
    <svg aria-hidden viewBox="0 0 14 12" className="h-3 w-3.5 shrink-0">
      {s.style === "bars" && <path d="M1 12V6h3v6zM5.5 12V2h3v10zM10 12V7h3v5z" fill={colorOf(s)} />}
      {s.style === "line" && <path d="M1 9L5 5L9 7L13 2" fill="none" stroke={colorOf(s)} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />}
      {s.style === "dots" && [[3, 8], [7, 4], [11, 7]].map(([x, y]) => <circle key={x} cx={x} cy={y} r="2" fill={colorOf(s)} />)}
    </svg>
  );
}

function Problems({ states, names }: { states: (readonly [Series, Binned | undefined])[]; names: Names }) {
  const t = useCT();
  const bad = states.filter(([, b]) => b?.state !== "ok");
  if (!bad.length) return null;
  const one = states.length === 1;
  return (
    <ul className={clsx("pointer-events-none absolute flex flex-col gap-1 text-xs text-fg-muted", one ? "inset-0 items-center justify-center" : "end-3 top-1 items-end")}>
      {bad.map(([s, b]) => (
        <li key={s.id} className="pointer-events-auto flex items-center gap-2 rounded-md bg-surface px-1.5 py-0.5" role={b?.state === "failed" ? "alert" : undefined} data-loading={!b || b.state === "pending" ? "true" : undefined}>
          {!one && <span>{names.name(s)}:</span>}
          {(!b || b.state === "pending") && t("lanePending")}
          {b?.state === "empty" && t("noValues")}
          {b?.state === "forbidden" && t("laneForbidden")}
          {b?.state === "failed" && (
            <>
              <span className="text-bad">{t("laneFailed", { error: b.error })}</span>
              <Button size="xs" onClick={b.retry}>
                {t("retry")}
              </Button>
            </>
          )}
        </li>
      ))}
    </ul>
  );
}

const LanePlot = memo(function LanePlot({ scale, height, grid, width, context, marks, notes, label }: { scale: LaneScale; height: number; grid: Grid; width: number; context: Context | null; marks: Props["marks"]; notes: Note[]; label: string }) {
  const x = (bin: number) => xOf(width, grid.n, bin);
  const first = grid.edges[0]!;
  const last = grid.edges[grid.n]!;
  const inside = (t: number) => t > first && t < last;
  return (
    <svg role="img" aria-label={label} width={width} height={height} className="block">
      {marks.eruptions &&
        context?.eruptions
          .filter((e) => e.from < last && (e.to ?? last) > first)
          .map((e) => {
            const a = xAt(width, grid, e.from);
            return <rect key={e.id} x={a} y={0} width={Math.max(2, xAt(width, grid, e.to ?? last) - a)} height={height} fill="var(--c-bad)" opacity={0.1} />;
          })}
      {notes.map((n) => {
        const a = xAt(width, grid, Date.parse(n.from) / 1000);
        const b = xAt(width, grid, Date.parse(n.to) / 1000);
        return b > a && <rect key={n.id} x={a} y={0} width={b - a} height={height} fill="var(--c-accent)" opacity={0.05} />;
      })}
      {scale.ticks.map((k) => (
        <g key={k.y}>
          <line x1={LEFT} x2={width - RIGHT} y1={k.y} y2={k.y} stroke="var(--c-line)" />
          <text x={LEFT - 8} y={Math.min(height - 3, Math.max(11, k.y + 4))} textAnchor="end" className="fill-fg-muted text-[12px] tabular-nums">
            {k.label}
          </text>
        </g>
      ))}
      {marks.levels && context?.levels.filter((l) => inside(l.at)).map((l) => <line key={l.at} x1={xAt(width, grid, l.at)} x2={xAt(width, grid, l.at)} y1={0} y2={height} stroke="var(--c-fg-subtle)" strokeDasharray="2 3" />)}
      {scale.drawn.map((d) => (
        <Marks key={d.series.id} d={d} x={x} floor={height - 6} alone={scale.drawn.length === 1 || d.base !== null} />
      ))}
    </svg>
  );
});

function Marks({ d, x, floor, alone }: { d: Drawn; x: (bin: number) => number; floor: number; alone: boolean }) {
  const color = colorOf(d.series);
  const dots = (v: Float64Array, bins: number[], hollow: boolean) =>
    bins.map((i) => {
      const y = d.y(v[i]!);
      return Number.isNaN(y) ? null : <circle key={`${hollow}${i}`} cx={x(i + 0.5)} cy={y} r={3} fill={hollow ? "none" : color} stroke={hollow ? color : "var(--c-surface)"} strokeWidth={hollow ? 1.5 : 1} opacity={hollow ? 0.7 : 1} />;
    });
  const measured = (v: Float64Array) => Array.from(v.keys()).filter((i) => !Number.isNaN(v[i]!));
  return (
    <g>
      {d.series.style === "bars" ? (
        <>
          <path d={barPath(d, x, floor)} fill={color} opacity={alone ? 1 : 0.6} />
          {d.before && <path d={stepPath(d.before, d.y, x, floor)} fill="none" stroke={alone ? "var(--c-fg-muted)" : color} strokeWidth={1.25} strokeDasharray="4 3" opacity={0.8} />}
        </>
      ) : d.series.style === "line" ? (
        <>
          {d.before && <path d={linePath(d.before, d.y, x)} fill="none" stroke={color} strokeWidth={1.5} strokeDasharray="4 3" opacity={0.75} />}
          <path d={linePath(d.now, d.y, x)} fill="none" stroke={color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
          {dots(d.now, lonePoints(d.now), false)}
        </>
      ) : (
        <>
          {d.before && dots(d.before, measured(d.before), true)}
          {dots(d.now, measured(d.now), false)}
        </>
      )}
    </g>
  );
}
