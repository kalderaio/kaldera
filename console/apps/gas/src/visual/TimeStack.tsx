import { useState, type KeyboardEvent, type PointerEvent } from "react";
import { Table2, LineChart } from "lucide-react";
import { formatDateTime } from "@openkaldera/app-sdk";
import { Button } from "@openkaldera/ui";
import { useGT } from "../shared/frame";
import { niceTicks, num, useWidth } from "../shared/ui";

type V = (number | null)[];
export type StackPanel =
  | { id: string; label: string; unit: string; kind: "bars"; values: V; err?: V; dots?: V; color: string; thresholds?: { value: number; label: string; tone: "warn" | "bad" }[]; digits?: number }
  | { id: string; label: string; unit: string; kind: "line"; values: V; lo?: V; hi?: V; color: string; digits?: number }
  | { id: string; label: string; unit: string; kind: "stack"; series: { label: string; color: string; values: V }[]; digits?: number }
  | { id: string; label: string; unit: string; kind: "missing"; reason: string };
export type StackMarker = { day: number; label: string; color: string };

const PAD_L = 56;
const PAD_R = 12;

function valuesOf(p: StackPanel): number[] {
  switch (p.kind) {
    case "bars":
      return [...p.values.map((v, i) => (v ?? 0) + (p.err?.[i] ?? 0)), ...(p.dots ?? []).map((v) => v ?? 0), ...(p.thresholds ?? []).map((t) => t.value)];
    case "line":
      return [...p.values, ...(p.hi ?? [])].map((v) => v ?? 0);
    default:
      return [0];
  }
}

/**
 * Daily series on one time axis, one panel per measure, with event markers drawn across every panel and a
 * crosshair (pointer or arrow keys) that reads every panel's value on a day. A table view lists the same values. With `height` the panels share that many pixels; without it each has its own.
 */
export function TimeStack({ days, panels, markers = [], label, height }: { days: string[]; panels: StackPanel[]; markers?: StackMarker[]; label: string; height?: number }) {
  const t = useGT();
  const [ref, w] = useWidth<HTMLDivElement>();
  const [at, setAt] = useState<number | null>(null);
  const [table, setTable] = useState(false);
  const W = Math.max(300, w || 640);
  const n = days.length;
  const colW = (W - PAD_L - PAD_R) / Math.max(1, n);
  const x = (i: number) => PAD_L + (i + 0.5) * colW;
  const pick = (e: PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const i = Math.floor((e.clientX - r.left - PAD_L) / colW);
    setAt(i >= 0 && i < n ? i : null);
  };
  const keys = (e: KeyboardEvent) => {
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      e.preventDefault();
      setAt((c) => Math.max(0, Math.min(n - 1, (c ?? n - 1) + (e.key === "ArrowLeft" ? -1 : 1))));
    } else if (e.key === "Escape") setAt(null);
  };
  const dayText = (d: string) => formatDateTime(`${d}T00:00:00Z`, { day: "numeric", month: "short", timeZone: "UTC" });
  const read = (p: StackPanel, i: number): string => {
    const d = p.kind === "missing" ? 0 : (p.digits ?? 0);
    switch (p.kind) {
      case "bars": {
        const v = p.values[i];
        return v === null || v === undefined ? "—" : `${num(v, d)}${p.err?.[i] ? ` ± ${num(p.err[i]!, d)}` : ""} ${p.unit}`;
      }
      case "line": {
        const v = p.values[i];
        return v === null || v === undefined ? "—" : `${num(v, d)} ${p.unit}`;
      }
      case "stack":
        return p.series.map((s) => `${s.label} ${num(s.values[i] ?? 0, d)}`).join(" · ");
      default:
        return "—";
    }
  };
  const names = [...new Map(markers.map((m) => [m.label, m])).values()].slice(0, 8);
  const heights = shareHeight(panels, height === undefined ? undefined : height - TOOLBAR - (names.length ? KEY_LINE : 0));
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p data-figure-skip className="text-xs text-fg-muted">{at !== null && days[at] ? t("readingOn", { day: dayText(days[at]) }) : t("stackHint")}</p>
        <Button size="sm" variant="ghost" onClick={() => setTable(!table)}>
          {table ? <LineChart aria-hidden className="size-4" /> : <Table2 aria-hidden className="size-4" />}
          {table ? t("showChart") : t("showTable")}
        </Button>
      </div>
      {table ? (
        <div className="max-h-[32rem] overflow-auto rounded-md border border-line">
          <table className="w-full text-sm">
            <caption className="sr-only">{label}</caption>
            <thead className="sticky top-0 bg-surface-2 text-xs text-fg-muted">
              <tr>
                <th scope="col" className="px-2 py-1 text-start">{t("day")}</th>
                {panels.map((p) => <th key={p.id} scope="col" className="px-2 py-1 text-end">{p.label}</th>)}
              </tr>
            </thead>
            <tbody>
              {days.map((d, i) => (
                <tr key={d} className="border-t border-line">
                  <th scope="row" className="px-2 py-1 text-start font-normal">{dayText(d)}</th>
                  {panels.map((p) => <td key={p.id} className="px-2 py-1 text-end tabular-nums">{read(p, i)}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div ref={ref} role="group" aria-label={label} tabIndex={0} onKeyDown={keys} onPointerMove={pick} onPointerLeave={() => setAt(null)}
          className="flex flex-col rounded-md focus-visible:outline-2 focus-visible:outline-accent">
          {panels.map((p, pi) => (
            <PanelRow key={p.id} p={p} H={heights[pi]!} W={W} n={n} x={x} colW={colW} at={at} markers={markers} last={pi === panels.length - 1} days={days} dayText={dayText} readout={at !== null ? read(p, at) : null} />
          ))}
          {names.length > 0 && (
            <ul className="mt-2 flex flex-wrap gap-x-[var(--d-gap)] gap-y-1 ps-14 text-xs text-fg-muted">
              {names.map((m) => (
                <li key={m.label} className="flex items-center gap-1.5"><span aria-hidden className="h-3 w-0.5" style={{ background: m.color }} />{m.label}</li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

/** The hint and table button over the panels, and the line of marker names under them. */
const TOOLBAR = 40;
const KEY_LINE = 28;
const ownHeight = (p: StackPanel) => (p.kind === "missing" ? 44 : p.kind === "bars" ? 130 : 100);

/** Each panel's height: a missing one keeps its one line of text, the others share the rest in proportion. */
function shareHeight(panels: StackPanel[], height?: number): number[] {
  if (height === undefined) return panels.map(ownHeight);
  const fixed = panels.filter((p) => p.kind === "missing").length * 44;
  const own = panels.reduce((a, p) => a + ownHeight(p), 0) - fixed;
  const k = own > 0 ? (height - fixed) / own : 1;
  return panels.map((p) => (p.kind === "missing" ? 44 : Math.max(64, Math.floor(ownHeight(p) * k))));
}

function PanelRow({ p, H, W, n, x, colW, at, markers, last, days, dayText, readout }: {
  p: StackPanel; H: number; W: number; n: number; x: (i: number) => number; colW: number; at: number | null; markers: StackMarker[]; last: boolean; days: string[]; dayText: (d: string) => string; readout: string | null;
}) {
  const top = 18;
  const bottom = last ? 24 : 6;
  const vals = p.kind === "stack" ? p.series[0] ? p.series[0].values.map((_, i) => p.series.reduce((s, x) => s + (x.values[i] ?? 0), 0)) : [0] : valuesOf(p);
  const lo = p.kind === "line" ? Math.min(...[...p.values, ...(p.lo ?? [])].filter((v): v is number => v !== null)) : 0;
  const hiRaw = Math.max(...vals.filter((v) => Number.isFinite(v)), 0);
  const lo0 = p.kind === "line" && Number.isFinite(lo) ? lo : 0;
  const hi0 = hiRaw > lo0 ? hiRaw : lo0 + 1;
  const ticks = [3, 2, 1].map((k) => niceTicks(lo0, hi0, k)).find((ts) => ts.length <= (H < 90 ? 3 : 4)) ?? niceTicks(lo0, hi0, 1);
  const y0 = ticks[0] ?? 0;
  const y1 = ticks[ticks.length - 1] ?? 1;
  const y = (v: number) => top + (1 - (v - y0) / (y1 - y0 || 1)) * (H - top - bottom);
  const bw = Math.max(1.5, colW * 0.7);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="block w-full" role="img" aria-label={`${p.label}${readout ? `: ${readout}` : ""}`}>
      <text x={PAD_L} y={12} fontSize={12} fontWeight={600} fill="var(--c-fg)">{p.unit ? `${p.label} (${p.unit})` : p.label}</text>
      {readout && <text x={W - PAD_R} y={12} fontSize={12} textAnchor="end" fill="var(--c-fg)">{readout}</text>}
      {p.kind === "missing" ? (
        <text x={PAD_L} y={34} fontSize={12} fill="var(--c-fg-muted)">{p.reason}</text>
      ) : (
        <>
          {ticks.map((v) => (
            <g key={v}>
              <line x1={PAD_L} x2={W - PAD_R} y1={y(v)} y2={y(v)} stroke="var(--c-line)" />
              <text x={PAD_L - 6} y={y(v) + 4} fontSize={12} textAnchor="end" fill="var(--c-fg-subtle)">{num(v, digitsFor(ticks))}</text>
            </g>
          ))}
          {markers.map((m, i) => (
            <line key={i} x1={x(m.day)} x2={x(m.day)} y1={top - 2} y2={H - bottom} stroke={m.color} strokeWidth={1.5} strokeDasharray="4 2" />
          ))}
          {p.kind === "bars" && (
            <g>
              {p.values.map((v, i) => v === null ? null : (
                <rect key={i} x={x(i) - bw / 2} y={y(v)} width={bw} height={Math.max(0, y(y0) - y(v))} fill={p.color} opacity={0.85} rx={1} />
              ))}
              {p.err?.map((e, i) => { const v = p.values[i]; return e && v !== null && v !== undefined ? <line key={i} x1={x(i)} x2={x(i)} y1={y(v + e)} y2={y(Math.max(y0, v - e))} stroke="var(--c-fg)" strokeWidth={1} /> : null; })}
              {p.dots?.map((d, i) => d === null ? null : <circle key={i} cx={x(i)} cy={y(d)} r={3.5} fill="var(--c-surface)" stroke="var(--c-fg)" strokeWidth={1.5} />)}
              {p.thresholds?.map((th) => (
                <g key={th.label}>
                  <line x1={PAD_L} x2={W - PAD_R} y1={y(th.value)} y2={y(th.value)} stroke={th.tone === "bad" ? "var(--c-bad)" : "var(--c-warn)"} strokeDasharray="6 3" strokeWidth={1.5} />
                  <text x={PAD_L + 4} y={y(th.value) < top + 14 ? y(th.value) + 13 : y(th.value) - 3} fontSize={12} fill={th.tone === "bad" ? "var(--c-bad)" : "var(--c-warn)"}>{th.label}</text>
                </g>
              ))}
            </g>
          )}
          {p.kind === "line" && (
            <g>
              {p.lo && p.hi && <path d={band(p.lo, p.hi, x, y)} fill={p.color} opacity={0.15} />}
              <path d={path(p.values, x, y)} fill="none" stroke={p.color} strokeWidth={2} />
              {p.values.map((v, i) => v === null ? null : <circle key={i} cx={x(i)} cy={y(v)} r={2} fill={p.color} />)}
            </g>
          )}
          {p.kind === "stack" && (
            <g>
              {Array.from({ length: n }, (_, i) => {
                let base = 0;
                return p.series.map((s) => {
                  const v = s.values[i] ?? 0;
                  const r = <rect key={`${s.label}-${i}`} x={x(i) - bw / 2} y={y(base + v)} width={bw} height={Math.max(0, y(base) - y(base + v))} fill={s.color} />;
                  base += v;
                  return r;
                });
              })}
            </g>
          )}
          {at !== null && <line x1={x(at)} x2={x(at)} y1={top - 2} y2={H - bottom} stroke="var(--c-fg)" strokeWidth={1} />}
          {last && days.map((d, i) => (i % Math.max(1, Math.ceil(n / Math.max(2, Math.floor(W / 90)))) === 0 ? (
            <text key={d} x={x(i)} y={H - 6} fontSize={12} textAnchor="middle" fill="var(--c-fg-subtle)">{dayText(d)}</text>
          ) : null))}
        </>
      )}
    </svg>
  );
}

function path(v: V, x: (i: number) => number, y: (v: number) => number) {
  let d = "";
  let pen = false;
  v.forEach((val, i) => {
    if (val === null || val === undefined) {
      pen = false;
      return;
    }
    d += `${pen ? "L" : "M"}${x(i)},${y(val)} `;
    pen = true;
  });
  return d;
}

function band(lo: V, hi: V, x: (i: number) => number, y: (v: number) => number) {
  const idx = lo.map((v, i) => (v !== null && hi[i] !== null ? i : -1)).filter((i) => i >= 0);
  if (idx.length < 2) return "";
  return `M${idx.map((i) => `${x(i)},${y(hi[i]!)}`).join(" L")} L${[...idx].reverse().map((i) => `${x(i)},${y(lo[i]!)}`).join(" L")} Z`;
}

function digitsFor(ticks: number[]) {
  const step = ticks.length > 1 ? ticks[1]! - ticks[0]! : 1;
  return Math.max(0, Math.ceil(-Math.log10(step) - 1e-9));
}
