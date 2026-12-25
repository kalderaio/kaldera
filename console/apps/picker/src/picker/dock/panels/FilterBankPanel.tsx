/**
 * The filter bank: one trace through several bands at once, stacked on a shared time axis with the picks drawn
 * across all, so an emergent onset shows in the band where it stands out. Click a band to place P there (Shift for
 * S), or move the cursor with the arrow keys and press P or S.
 */
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { formatNumber, useT } from "@kalderaio/app-sdk";
import { fieldClassXs, PanelSection } from "@kalderaio/ui";
import { dataKey, formatInstant, type Phase } from "@kalderaio/wavecharts";
import clsx from "clsx";
import { pickerMessages } from "../../../messages";
import { bandFilter, defaultBands, formatBands, parseBands, type Band } from "../../tools/filterBank";
import type { DockContext } from "../context";
import { PANEL_TOP, PanelNote, useLoaded } from "./toolkit";

type View = { kind: "minmax"; min: Float32Array; max: Float32Array } | { kind: "points"; x: Float32Array; y: Float32Array } | { kind: "empty" };

const COLS = 300;
const ROW_H = 48;

/** The range shown: around the event's onset (room before it for the noise), else the seismogram's window. */
export function bankRange(ctx: Pick<DockContext, "window" | "focus">): { t0: number; t1: number } | null {
  if (ctx.window) {
    const d = ctx.window.end - ctx.window.start;
    return { t0: ctx.window.start - Math.max(5000, d * 0.3), t1: ctx.window.start + Math.max(15_000, d * 0.7) };
  }
  return ctx.focus ? { t0: ctx.focus.start, t1: ctx.focus.end } : null;
}

function path(v: View, t0: number, t1: number, w: number, h: number): string {
  if (v.kind === "empty") return "";
  if (v.kind === "minmax") {
    let peak = 0;
    for (let i = 0; i < v.min.length; i++) if (!Number.isNaN(v.min[i]!)) peak = Math.max(peak, Math.abs(v.min[i]!), Math.abs(v.max[i]!));
    const s = peak > 0 ? (h / 2) * 0.92 / peak : 0;
    let d = "";
    for (let i = 0; i < v.min.length; i++) {
      if (Number.isNaN(v.min[i]!)) continue;
      const x = ((i + 0.5) / v.min.length) * w;
      d += `M${x.toFixed(1)},${(h / 2 - v.max[i]! * s).toFixed(1)}L${x.toFixed(1)},${(h / 2 - v.min[i]! * s + 0.5).toFixed(1)}`;
    }
    return d;
  }
  let peak = 0;
  for (let i = 0; i < v.y.length; i++) peak = Math.max(peak, Math.abs(v.y[i]!));
  const s = peak > 0 ? (h / 2) * 0.92 / peak : 0;
  let d = "";
  for (let i = 0; i < v.x.length; i++) d += `${d ? "L" : "M"}${(((v.x[i]! - t0) / (t1 - t0)) * w).toFixed(1)},${(h / 2 - v.y[i]! * s).toFixed(1)}`;
  return d;
}

export function FilterBankPanel({ ctx }: { ctx: DockContext }) {
  const t = useT(pickerMessages);
  const sids = ctx.tracks.map((tr) => tr.sid);
  const lastP = [...ctx.picks].filter((p) => p.phase === "P").sort((a, b) => a.time - b.time)[0]?.sid;
  const sid = (ctx.settings.dockBankSid && sids.includes(ctx.settings.dockBankSid) ? ctx.settings.dockBankSid : null) ?? lastP ?? sids[0] ?? null;
  const fallback = useMemo(() => defaultBands(ctx.volcano), [ctx.volcano]);
  const bands: Band[] = (ctx.settings.dockBankBands ? parseBands(ctx.settings.dockBankBands) : null) ?? fallback;
  const [text, setText] = useState<string | null>(null);
  const kept = useRef<{ t0: number; t1: number } | null>(null);
  const fresh = bankRange(ctx);
  if (fresh && (ctx.follow || !kept.current)) kept.current = fresh;
  const range = kept.current;
  const loaded = useLoaded(ctx.client, sid && range ? [{ sid, t0: range.t0 - 5000, t1: range.t1 + 5000 }] : []);
  const [views, setViews] = useState<View[] | null>(null);
  const [cursor, setCursor] = useState<number | null>(null);
  const bandKey = formatBands(bands);

  useEffect(() => {
    if (!sid || !range || loaded === null) return;
    let live = true;
    void ctx.client
      .view(bands.map((b) => ({ key: dataKey(sid), filter: bandFilter(b) })), { t0: range.t0, t1: range.t1, width: COLS })
      .then((r) => live && setViews(r.tracks as View[]))
      .catch(() => live && setViews(null));
    return () => {
      live = false;
    };
  }, [sid, range?.t0, range?.t1, bandKey, loaded]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!sid || !range) return <PanelNote title={t("wbNoWindow")} body={t("fbNoWindowBody")} />;

  const span = range.t1 - range.t0;
  const timeAt = (e: MouseEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return range.t0 + ((e.clientX - r.left) / r.width) * span;
  };
  const place = (phase: Phase, at: number) => {
    if (!ctx.readOnly) ctx.placePick(sid, phase, at);
  };
  const key = (e: KeyboardEvent<SVGSVGElement>) => {
    const step = (e.shiftKey ? 0.05 : 0.005) * span;
    const c = cursor ?? (range.t0 + range.t1) / 2;
    if (e.key === "ArrowRight") setCursor(Math.min(range.t1, c + step));
    else if (e.key === "ArrowLeft") setCursor(Math.max(range.t0, c - step));
    else if ((e.key === "p" || e.key === "P") && cursor !== null) place("P", cursor);
    else if ((e.key === "s" || e.key === "S") && cursor !== null) place("S", cursor);
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  const picks = ctx.picks.filter((p) => p.sid === sid && p.time >= range.t0 && p.time <= range.t1);
  const x = (tm: number) => ((tm - range.t0) / span) * COLS;
  const ticks = Array.from({ length: 5 }, (_, i) => range.t0 + ((i + 0.5) * span) / 5);
  const commit = () => {
    if (text === null) return;
    const parsed = parseBands(text);
    if (parsed) ctx.setSettings({ dockBankBands: formatBands(parsed) });
    setText(null);
  };
  const invalid = text !== null && !parseBands(text);

  return (
    <div className="flex flex-col text-sm">
      <div className={PANEL_TOP}>
        <label className="flex min-w-0 items-center gap-1.5 text-xs">
          <span className="shrink-0 text-fg-muted">{t("fbStream")}</span>
          <select className={clsx(fieldClassXs, "flex-1")} value={sid} onChange={(e) => ctx.setSettings({ dockBankSid: e.target.value })}>
            {ctx.tracks.map((tr) => (
              <option key={tr.sid} value={tr.sid}>{tr.label}</option>
            ))}
          </select>
        </label>
        <div className="relative">
          <svg
            viewBox={`0 0 ${COLS} ${bands.length * ROW_H + 18}`}
            preserveAspectRatio="none"
            className="block w-full cursor-crosshair rounded bg-surface-2 outline-none focus-visible:ring-2 focus-visible:ring-accent"
            style={{ height: bands.length * ROW_H + 18 }}
            role="application"
            tabIndex={0}
            aria-label={t("fbLabel", { station: ctx.tracks.find((tr) => tr.sid === sid)?.label ?? sid, count: bands.length })}
            aria-describedby="fb-help"
            onClick={(e) => {
              const at = timeAt(e);
              setCursor(at);
              place(e.shiftKey ? "S" : "P", at);
            }}
            onMouseMove={(e) => setCursor(timeAt(e))}
            onKeyDown={key}
          >
            {bands.map((b, i) => (
              <g key={`${b[0]}-${b[1]}`} transform={`translate(0 ${i * ROW_H})`}>
                {i > 0 && <line x1={0} x2={COLS} y1={0} y2={0} stroke="var(--c-line)" vectorEffect="non-scaling-stroke" />}
                {views?.[i] && <path d={path(views[i]!, range.t0, range.t1, COLS, ROW_H)} stroke="var(--c-fg)" strokeWidth={1} fill="none" vectorEffect="non-scaling-stroke" />}
              </g>
            ))}
            {picks.map((p) => (
              <line key={p.id} x1={x(p.time)} x2={x(p.time)} y1={0} y2={bands.length * ROW_H} stroke={p.phase === "P" ? "var(--c-accent)" : "var(--c-warn)"} strokeWidth={2} vectorEffect="non-scaling-stroke" />
            ))}
            {cursor !== null && <line x1={x(cursor)} x2={x(cursor)} y1={0} y2={bands.length * ROW_H} stroke="var(--c-fg-muted)" strokeDasharray="3 3" vectorEffect="non-scaling-stroke" />}
            <line x1={0} x2={COLS} y1={bands.length * ROW_H} y2={bands.length * ROW_H} stroke="var(--c-line)" vectorEffect="non-scaling-stroke" />
          </svg>
          {/* Labels over the stretched drawing, so the text keeps its size. */}
          <div aria-hidden className="pointer-events-none absolute inset-0 grid text-xs" style={{ gridTemplateRows: `repeat(${bands.length}, ${ROW_H}px) 18px` }}>
            {bands.map((b) => (
              <span key={`${b[0]}-${b[1]}`} className="self-start ps-1 pt-0.5 font-semibold text-fg-muted">
                {formatNumber(b[0])}–{formatNumber(b[1])} Hz
              </span>
            ))}
            <span className="flex justify-between px-1 tabular-nums text-fg-muted">
              {ticks.map((tm) => (
                <span key={tm}>{formatInstant(tm, ctx.timeZone, false).slice(11, 19)}</span>
              ))}
            </span>
          </div>
        </div>
        <p id="fb-help" className="text-xs text-fg-muted">{t("fbHelp")}</p>
      </div>
      <PanelSection title={t("fbBands")} summary={formatBands(bands)} storageKey="picker.dock.bank.bands" defaultOpen={false}>
        <input
          aria-label={t("fbBands")}
          className={clsx(fieldClassXs, "w-full")}
          value={text ?? formatBands(bands)}
          aria-invalid={invalid}
          onChange={(e) => setText(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Enter") commit();
            if (e.key === "Escape") setText(null);
          }}
        />
        <p className="mt-1 text-xs text-fg-muted">{ctx.settings.dockBankBands ? t("fbOwnBands") : ctx.volcano?.spectral?.ssam ? t("fbSsamBands") : t("fbDefaultBands")}</p>
      </PanelSection>
    </div>
  );
}
