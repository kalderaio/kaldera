import { useRef, useState, type KeyboardEvent } from "react";
import { useMediaHistograms, useMediaUsage, type MediaStream } from "@openkaldera/sdk";
import { cameraName } from "../model";
import { fmt, useCamerasT } from "../text";
import { bucketFor, captureMatrix, fractionOf, level } from "../timeline";

const SHADE = ["bg-surface-2", "bg-accent/25", "bg-accent/50", "bg-accent/75", "bg-accent"] as const;

/**
 * Captures per camera per bucket across the window: one row per camera, darker where more
 * files arrived, gaps where none. A column is a button (one tab stop, arrows move): it narrows the search to that
 * bucket.
 */
export function CaptureChart({ streams, from, to, at, onZoom }: { streams: MediaStream[]; from: string; to: string; at: string | null; onZoom: (from: string, to: string) => void }) {
  const t = useCamerasT();
  const span = Date.parse(to) - Date.parse(from);
  const bucketS = bucketFor(span);
  const sids = streams.map((s) => s.sid).sort();
  const hourly = bucketS >= 3600;
  const usage = useMediaUsage(hourly ? sids : [], from, to, bucketS);
  const fine = useMediaHistograms(hourly ? [] : sids, from, to, bucketS);
  const pending = hourly ? usage.isPending : fine.isPending;
  const ordered = streams.map((s) => s.sid);
  const m = captureMatrix((hourly ? usage.data?.streams : fine.streams) ?? [], ordered, from, to, bucketS);
  const [col, setCol] = useState(0);
  const [hover, setHover] = useState<number | null>(null);
  const buttons = useRef<HTMLDivElement>(null);
  const n = m.columns.length;
  const totalAt = (i: number) => m.rows.reduce((s, r) => s + (r.cells[i]?.files ?? 0), 0);
  const range = (i: number) => {
    const start = m.columns[i]!;
    return { from: new Date(start).toISOString(), to: new Date(start + bucketS * 1000).toISOString() };
  };
  const label = (i: number) => t("chartColumn", { from: fmt.dateTime(m.columns[i]!), to: fmt.hour(m.columns[i]! + bucketS * 1000), count: totalAt(i) });
  const onKey = (e: KeyboardEvent) => {
    const next = e.key === "ArrowRight" ? col + 1 : e.key === "ArrowLeft" ? col - 1 : e.key === "Home" ? 0 : e.key === "End" ? n - 1 : null;
    if (next === null) return;
    e.preventDefault();
    const c = Math.max(0, Math.min(n - 1, next));
    setCol(c);
    buttons.current?.querySelectorAll<HTMLButtonElement>("button")[c]?.focus();
  };
  if (streams.length === 0 || n === 0) return null;
  const total = m.rows.reduce((s, r) => s + r.total, 0);
  const shown = hover ?? null;

  return (
    <figure className="border-b border-line bg-surface px-3 py-2">
      <figcaption className="mb-1 flex flex-wrap items-baseline gap-x-3 text-xs text-fg-muted">
        <span className="font-semibold uppercase tracking-wide">{t("chartTitle")}</span>
        <span>{t("chartPer", { every: fmt.every(bucketS) })}</span>
        <span role="status" className="ms-auto tabular-nums">
          {shown !== null ? label(shown) : pending ? "" : t("chartTotal", { count: total })}
        </span>
      </figcaption>
      <div className="flex max-h-60 gap-2 overflow-y-auto">
        <ul aria-hidden className="w-24 shrink-0 sm:w-40">
          {m.rows.map((r, i) => (
            <li key={r.sid} className="flex h-3.5 items-center justify-between gap-1 text-xs leading-none text-fg-muted">
              <span className="truncate">{cameraName(streams[i]!)}</span>
              <span className="tabular-nums max-sm:hidden">{fmt.count(r.total)}</span>
            </li>
          ))}
        </ul>
        <div className="relative min-w-0 flex-1">
          <div aria-hidden className={pending ? "animate-pulse motion-reduce:animate-none" : ""}>
            {m.rows.map((r) => (
              <div key={r.sid} className="flex h-3.5 gap-px py-px">
                {r.cells.map((c, i) => (
                  <span key={c.start} className={`flex-1 rounded-[1px] ${SHADE[level(c.files, m.max)]} ${hover === i ? "ring-1 ring-fg/40" : ""}`} />
                ))}
              </div>
            ))}
          </div>
          {at && <span aria-hidden className="pointer-events-none absolute inset-y-0 w-0.5 bg-bad" style={{ insetInlineStart: `${fractionOf(Date.parse(at), Date.parse(from), Date.parse(to)) * 100}%` }} />}
          <div ref={buttons} role="group" aria-label={t("chartColumns")} onKeyDown={onKey} className="absolute inset-0 flex" onPointerLeave={() => setHover(null)}>
            {m.columns.map((start, i) => (
              <button
                key={start}
                type="button"
                tabIndex={i === col ? 0 : -1}
                aria-label={label(i)}
                onPointerEnter={() => setHover(i)}
                onFocus={() => {
                  setCol(i);
                  setHover(i);
                }}
                onBlur={() => setHover(null)}
                onClick={() => {
                  const r = range(i);
                  onZoom(r.from, r.to);
                }}
                className="flex-1 focus-visible:outline-2 focus-visible:outline-accent"
              />
            ))}
          </div>
          <div aria-hidden className="sticky bottom-0 mt-0.5 flex justify-between bg-surface text-xs tabular-nums text-fg-muted">
            <span>{fmt.dateTime(from)}</span>
            <span className="max-sm:hidden">{fmt.dateTime((Date.parse(from) + Date.parse(to)) / 2)}</span>
            <span>{fmt.dateTime(to)}</span>
          </div>
        </div>
      </div>
    </figure>
  );
}
