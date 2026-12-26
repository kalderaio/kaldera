import { useMemo, type KeyboardEvent, type MouseEvent } from "react";
import { clsx } from "clsx";
import { ArrowDownUp, X } from "lucide-react";
import { Alert, Button, FigureButton, IconButton, Select } from "@openkaldera/ui";
import { formatNumber } from "@openkaldera/i18n";
import type { Binned, SourceTargets } from "../api/data";
import { sourceOf } from "../api/sources";
import type { Grid } from "../model/grid";
import { allSeries, findSeries, type Series, type Spec } from "../model/spec";
import { maxLag, paired, relation, scan, strongest, type Relation } from "../model/stats";
import { binText, useCT, type CT } from "../text";
import type { Names } from "./names";
import { niceTicks } from "./plot";

const MOST_PAIRS = 12;
const WIDTH = 288;
const RAIN_MOVES = new Set(["deformation", "gas", "seismic"]);
const strength = (r: number) => (Number.isNaN(r) ? "–" : formatNumber(r, { minimumFractionDigits: 2, maximumFractionDigits: 2, signDisplay: "exceptZero" }));
const found = (r: Relation) => r.verdict === "together" || r.verdict === "opposite";

type Props = {
  spec: Spec;
  grid: Grid;
  now: number;
  binned: Map<string, Binned>;
  names: Names;
  targets: Map<string, SourceTargets>;
  onPair: (pair: Spec["pair"]) => void;
  onShift: (id: string, shift: number) => void;
  onDays: () => void;
  onRain: () => void;
  onClose: () => void;
};

/** Whether two series move together, at what delay, and how far that can be trusted. */
export function RelationPanel({ spec, grid, now, binned, names, targets, onPair, onShift, onDays, onRain, onClose }: Props) {
  const t = useCT();
  const list = allSeries(spec);
  // The step still running holds only part of its values.
  const n = grid.edges[grid.n]! > now ? grid.n - 1 : grid.n;
  const values = useMemo(() => new Map([...binned].map(([id, b]) => [id, b.values.subarray(0, n)])), [binned, n]);
  const a = spec.pair ? findSeries(spec, spec.pair.a) : undefined;
  const b = spec.pair ? findSeries(spec, spec.pair.b) : undefined;
  const options = list.map((s) => ({ value: s.id, label: names.full({ ...s, shift: 0 }) }));
  const other = (id: string) => list.find((s) => s.id !== id)?.id ?? "";
  const choose = (which: "a" | "b", id: string) => {
    const kept = which === "a" ? spec.pair?.b : spec.pair?.a;
    const rest = kept && kept !== id ? kept : (which === "a" ? spec.pair?.a : spec.pair?.b) || other(id);
    onPair(which === "a" ? { a: id, b: rest === id ? other(id) : rest, lag: 0 } : { a: rest === id ? other(id) : rest, b: id, lag: 0 });
  };
  return (
    <section aria-label={t("relationship")} className="flex min-w-0 flex-col gap-3 p-3 text-sm">
      <header className="flex items-center gap-2">
        <div className="min-w-0 flex-1">
          <h2 className="font-semibold text-fg">{t("relationship")}</h2>
          {!spec.pair && <p className="text-xs text-fg-muted">{list.length < 2 ? t("needTwo") : t("relationBody")}</p>}
        </div>
        <IconButton icon={X} label={t("cancelRelation")} onClick={onClose} />
      </header>
      {list.length > 1 && (
        <div className="flex items-center gap-1">
          <div className="flex min-w-0 flex-1 flex-col gap-1.5">
            <Select aria-label={t("seriesA")} value={a?.id ?? ""} placeholder={t("chooseSeries")} options={options} onChange={(e) => choose("a", e.target.value)} />
            <Select aria-label={t("seriesB")} value={b?.id ?? ""} placeholder={t("chooseSeries")} options={options} onChange={(e) => choose("b", e.target.value)} />
          </div>
          <IconButton icon={ArrowDownUp} label={t("swap")} disabled={!spec.pair} onClick={() => spec.pair && onPair({ a: spec.pair.b, b: spec.pair.a, lag: -spec.pair.lag })} />
        </div>
      )}
      {a && b && <Pair key={`${a.id} ${b.id}`} {...{ a, b, spec, grid, values, names, targets, onPair, onShift, onDays, onRain }} />}
      {list.length > 2 && <Pairs list={list.slice(0, MOST_PAIRS)} values={values} names={names} pair={spec.pair} onPair={onPair} />}
    </section>
  );
}

type PairProps = Pick<Props, "spec" | "grid" | "names" | "targets" | "onPair" | "onShift" | "onDays" | "onRain"> & { a: Series; b: Series; values: Map<string, Float64Array> };

function Pair({ a, b, spec, grid, values, names, targets, onPair, onShift, onDays, onRain }: PairProps) {
  const t = useCT();
  const x = values.get(a.id)!;
  const y = values.get(b.id)!;
  const max = maxLag(x.length, grid.step);
  const lags = useMemo(() => scan(x, y, max), [x, y, max]);
  const asked = spec.pair!.lag;
  const lag = Math.max(-max, Math.min(max, asked));
  const r = useMemo(() => (lag === 0 ? relation(x, y, 0) : lags[lag + max]!), [x, y, lag, lags, max]);
  const best = useMemo(() => strongest(lags), [lags]);
  const name = (s: Series) => names.name(s);
  const steps = (k: number) => ({ n: Math.abs(k), unit: names.steps(k) });
  const setLag = (k: number) => onPair({ a: a.id, b: b.id, lag: k });
  const daily = grid.step === "hour" && [a, b].some((s) => sourceOf(s.source)?.finest === "day");
  const rain = found(r) && !allSeries(spec).some((s) => s.source === "rain") && (targets.get("rain")?.targets.length ?? 0) > 0 && [a, b].some((s) => RAIN_MOVES.has(sourceOf(s.source)?.group ?? ""));
  // Drawing the earlier one later lines the two up.
  const mover = lag >= 0 ? a : b;
  return (
    <>
      <div className="flex flex-col gap-1" role="status">
        <div className="flex items-baseline gap-2">
          <span className="text-2xl font-semibold tabular-nums text-fg">{strength(r.r)}</span>
          <span className="text-xs text-fg-muted">{t("strength")}</span>
        </div>
        <p className="font-medium text-fg">{t(`v_${r.verdict}`)}</p>
        <p className="text-xs text-fg-muted">
          {lag === 0 ? t("atSame") : t(lag > 0 ? "bFollows" : "aFollows", { a: name(a), b: name(b), ...steps(lag) })}{" "}
          {t("evidence", { ...steps(r.n), k: Math.max(0, Math.round(r.independent)) })}
        </p>
        {found(r) && <p className="text-xs text-fg-muted">{t("notCause")}</p>}
      </div>
      {found(r) && r.drift && <Alert type="warning" announce={false} header={t("driftTitle")}>{t("driftBody")}</Alert>}
      {daily && <Alert type="info" announce={false} header={t("dailyTitle")}><p>{t("dailyBody")}</p><Button size="xs" className="mt-2" onClick={onDays}>{t("useDays")}</Button></Alert>}
      {rain && <Alert type="info" announce={false} header={t("rainTitle")}><p>{t("rainBody")}</p><Button size="xs" className="mt-2" onClick={onRain}>{t("addRain")}</Button></Alert>}
      {best && (
        <section aria-label={t("lagChart")} data-figure-root className="flex flex-col gap-1">
          <h3 className="flex items-center justify-between text-xs font-semibold text-fg">
            {t("lagChart")}
            <span data-figure-actions><FigureButton always size="xs" title={`${t("lagChart")}: ${name(a)}, ${name(b)}`} /></span>
          </h3>
          <LagChart t={t} lags={lags} max={max} lag={lag} names={names} onLag={setLag} />
          <p className="text-xs text-fg-muted">{t("lagHelp", { a: name(a), b: name(b) })}</p>
          <div className="flex flex-wrap gap-1.5">
            {best.lag !== lag && <Button size="xs" onClick={() => setLag(best.lag)}>{t("lagBest", steps(best.lag))}</Button>}
            {lag !== 0 && <Button size="xs" onClick={() => setLag(0)}>{t("lagZero")}</Button>}
            {lag !== 0 && mover.shift !== Math.abs(lag) && <Button size="xs" onClick={() => onShift(mover.id, Math.abs(lag))}>{t("drawShift", { a: name(mover), ...steps(lag) })}</Button>}
            {mover.shift !== 0 && <Button size="xs" onClick={() => onShift(mover.id, 0)}>{t("drawBack")}</Button>}
          </div>
        </section>
      )}
      {r.n > 1 && <Scatter t={t} a={x} b={y} lag={lag} grid={grid} names={names} sa={a} sb={b} />}
    </>
  );
}

function LagChart({ t, lags, max, lag, names, onLag }: { t: CT; lags: Relation[]; max: number; lag: number; names: Names; onLag: (k: number) => void }) {
  const H = 96;
  const left = 26;
  const wide = (WIDTH - left - 4) / lags.length;
  const y = (r: number) => 8 + ((1 - r) / 2) * (H - 30);
  const x = (k: number) => left + (k + max + 0.5) * wide;
  const say = (k: number) => t("lagValue", { n: k, unit: names.steps(k), r: strength(lags[k + max]!.r) });
  const pick = (e: MouseEvent<SVGSVGElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    if (!box.width) return;
    const at = Math.floor((((e.clientX - box.left) / box.width) * WIDTH - left) / wide);
    onLag(Math.max(0, Math.min(lags.length - 1, at)) - max);
  };
  const key = (e: KeyboardEvent) => {
    const to = { ArrowRight: lag + 1, ArrowUp: lag + 1, ArrowLeft: lag - 1, ArrowDown: lag - 1, Home: -max, End: max }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    onLag(Math.max(-max, Math.min(max, to)));
  };
  return (
    <svg
      viewBox={`0 0 ${WIDTH} ${H}`} role="slider" tabIndex={0} aria-label={t("lagSlider")} aria-valuemin={-max} aria-valuemax={max} aria-valuenow={lag} aria-valuetext={say(lag)}
      onClick={pick} onKeyDown={key} className="block w-full cursor-pointer rounded-md"
    >
      {[1, 0, -1].map((v) => (
        <g key={v}>
          <line x1={left} x2={WIDTH - 4} y1={y(v)} y2={y(v)} stroke={v ? "var(--c-line)" : "var(--c-fg-subtle)"} />
          <text x={left - 5} y={y(v) + 4} textAnchor="end" className="fill-fg-muted text-[12px]">{v}</text>
        </g>
      ))}
      <rect x={x(lag) - wide / 2 - 1} y={y(1)} width={wide + 2} height={y(-1) - y(1)} fill="var(--c-accent)" opacity={0.18} />
      {lags.map((r) => !Number.isNaN(r.r) && (
        <rect key={r.lag} x={x(r.lag) - wide / 2 + (wide > 4 ? 0.75 : 0)} width={Math.max(0.8, wide - (wide > 4 ? 1.5 : 0))} y={Math.min(y(0), y(r.r))} height={Math.max(0.5, Math.abs(y(r.r) - y(0)))} fill={found(r) ? "var(--c-accent)" : "var(--c-control)"}>
          <title>{say(r.lag)}</title>
        </rect>
      ))}
      {[-max, 0, max].map((k) => (
        <text key={k} x={k === 0 ? x(0) : k < 0 ? left : WIDTH - 4} y={H - 5} textAnchor={k === 0 ? "middle" : k < 0 ? "start" : "end"} className="fill-fg-muted text-[12px] tabular-nums">
          {k > 0 ? `+${k}` : k}
        </text>
      ))}
    </svg>
  );
}

/** One point for each step, darker the later it is. */
function Scatter({ t, a, b, lag, grid, names, sa, sb }: { t: CT; a: Float64Array; b: Float64Array; lag: number; grid: Grid; names: Names; sa: Series; sb: Series }) {
  const H = 176;
  const left = 46;
  const p = useMemo(() => paired(a, b, lag), [a, b, lag]);
  const span = (v: number[]) => {
    const lo = v.reduce((m, k) => Math.min(m, k), Infinity);
    const hi = v.reduce((m, k) => Math.max(m, k), -Infinity);
    return lo === hi ? ([lo - 1, hi + 1] as const) : ([lo, hi] as const);
  };
  const [x0, x1] = span(p.x);
  const [y0, y1] = span(p.y);
  const x = (v: number) => left + 6 + ((v - x0) / (x1 - x0)) * (WIDTH - left - 16);
  const y = (v: number) => H - 26 - ((v - y0) / (y1 - y0)) * (H - 40);
  const short = (v: number) => formatNumber(v, { notation: "compact", maximumSignificantDigits: 3 });
  const title = t("scatter", { a: names.name(sa), b: names.name(sb) });
  const shade = (i: number) => 25 + 75 * (i / Math.max(1, a.length - 1));
  return (
    <section aria-label={title} data-figure-root className="flex flex-col gap-1">
      <h3 className="flex items-center justify-between gap-2 text-xs font-semibold text-fg">
        {title}
        <span data-figure-actions><FigureButton always size="xs" title={title} /></span>
      </h3>
      <svg viewBox={`0 0 ${WIDTH} ${H}`} role="img" aria-label={title} className="block w-full">
        {niceTicks(y0, y1, 4).map((v) => (
          <g key={v}>
            <line x1={left} x2={WIDTH - 4} y1={y(v)} y2={y(v)} stroke="var(--c-line)" />
            <text x={left - 5} y={y(v) + 4} textAnchor="end" className="fill-fg-muted text-[12px] tabular-nums">{short(v)}</text>
          </g>
        ))}
        {niceTicks(x0, x1, 4).map((v) => (
          <text key={v} x={x(v)} y={H - 6} textAnchor={x(v) > WIDTH - 20 ? "end" : "middle"} className="fill-fg-muted text-[12px] tabular-nums">{short(v)}</text>
        ))}
        {p.x.map((v, i) => (
          <circle key={p.at[i]} cx={x(v)} cy={y(p.y[i]!)} r={4} fill={`color-mix(in srgb, var(--c-accent) ${shade(p.at[i]!)}%, var(--c-surface))`} stroke="var(--c-surface)" strokeWidth={1}>
            <title>{binText(t, grid, p.at[i]!)}</title>
          </circle>
        ))}
      </svg>
      <div className="flex items-center gap-1.5 text-xs text-fg-muted">
        {t("older")}
        <span aria-hidden className="h-2 w-16 rounded-full" style={{ background: "linear-gradient(to right, color-mix(in srgb, var(--c-accent) 25%, var(--c-surface)), var(--c-accent))" }} />
        {t("newer")}
      </div>
    </section>
  );
}

/** Every pair at the same time, held to a higher standard because there are many. */
function Pairs({ list, values, names, pair, onPair }: { list: Series[]; values: Map<string, Float64Array>; names: Names; pair: Spec["pair"]; onPair: (p: Spec["pair"]) => void }) {
  const t = useCT();
  const tries = (list.length * (list.length - 1)) / 2;
  const cells = useMemo(() => list.map((a, i) => list.slice(0, i).map((b) => relation(values.get(b.id)!, values.get(a.id)!, 0, tries))), [list.map((s) => s.id).join(), values, tries]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <section aria-label={t("pairs")} className="flex flex-col gap-1.5">
      <h3 className="text-xs font-semibold text-fg">{t("pairs")}</h3>
      <div className="overflow-x-auto">
        <table className="text-xs tabular-nums">
          <tbody>
            {list.map((a, i) => (
              <tr key={a.id}>
                <th scope="row" className="max-w-32 truncate pe-1.5 text-start font-normal text-fg" title={names.full({ ...a, shift: 0 })}>
                  {i + 1}. {names.name(a)}
                </th>
                {cells[i]!.map((r, j) => {
                  const b = list[j]!;
                  const on = pair && ((pair.a === b.id && pair.b === a.id) || (pair.a === a.id && pair.b === b.id));
                  const words = { a: names.name(b), b: names.name(a), r: strength(r.r) };
                  const label = t(found(r) ? "pairCell" : "pairCellNone", words);
                  return (
                    <td key={b.id} className="p-px">
                      <button
                        type="button" aria-label={label} title={label} aria-pressed={!!on} onClick={() => onPair({ a: b.id, b: a.id, lag: 0 })}
                        className={clsx("flex h-6 w-9 items-center justify-center rounded text-fg hover:outline-1 hover:outline-control", on && "outline-2 outline-accent", !found(r) && "bg-surface-2")}
                        style={found(r) ? { background: `color-mix(in srgb, var(${r.r > 0 ? "--cor-1" : "--cor-2"}) ${Math.round(Math.abs(r.r) * 45)}%, var(--c-surface))` } : undefined}
                      >
                        {found(r) && strength(r.r)}
                      </button>
                    </td>
                  );
                })}
                <td className="ps-1 text-fg-muted">{i < list.length - 1 && i + 1}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-xs text-fg-muted">{t("pairsHelp")}</p>
    </section>
  );
}
