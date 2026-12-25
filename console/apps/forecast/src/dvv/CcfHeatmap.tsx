import { useEffect, useRef } from "react";
import type { Ccf } from "../api/schemas";
import { dayText, num, useFT, useWidth } from "../shared/frame";

/** -1 (blue) through 0 (surface) to +1 (red), as an rgb triple for the canvas. */
function rgb(v: number): [number, number, number] {
  const f = Math.max(-1, Math.min(1, v));
  const a = Math.abs(f);
  const base: [number, number, number] = [245, 246, 250];
  const end: [number, number, number] = f >= 0 ? [179, 38, 30] : [47, 75, 196];
  return [0, 1, 2].map((i) => Math.round(base[i]! + (end[i]! - base[i]!) * a)) as [number, number, number];
}

/** The lag axis under the matrix, in pixels. */
const AXIS = 16;

/** A pair's daily correlations: days down, lag across, each day scaled to its peak, the coda window marked on both
 * sides (positive lags only for one station). Fills `height`, and scrolls when the days need more than that. */
export function CcfHeatmap({ data, height }: { data: Ccf; height: number }) {
  const t = useFT();
  const [ref, width] = useWidth<HTMLDivElement>(600);
  const canvas = useRef<HTMLCanvasElement>(null);
  const L = 44;
  const W = Math.max(240, width - L);
  const rows = data.days.length;
  const rowH = Math.max(2, Math.min(24, (height - AXIS) / Math.max(rows, 1)));
  const H = Math.max(40, rows * rowH);
  const lags = data.lags_s;
  const lag0 = lags[0] ?? -1;
  const lag1 = lags.at(-1) ?? 1;
  const x = (s: number) => ((s - lag0) / Math.max(lag1 - lag0, 1e-9)) * W;
  useEffect(() => {
    const c = canvas.current;
    let ctx: CanvasRenderingContext2D | null = null;
    try {
      ctx = c?.getContext("2d") ?? null;
    } catch {
      ctx = null;
    }
    if (!c || !ctx || !lags.length) return;
    const img = ctx.createImageData(lags.length, Math.max(rows, 1));
    data.matrix.forEach((row, r) => {
      for (let j = 0; j < lags.length; j++) {
        const [R, G, B] = row ? rgb(row[j] ?? 0) : [220, 222, 228];
        const o = (r * lags.length + j) * 4;
        img.data[o] = R;
        img.data[o + 1] = G;
        img.data[o + 2] = B;
        img.data[o + 3] = 255;
      }
    });
    c.width = lags.length;
    c.height = Math.max(rows, 1);
    ctx.putImageData(img, 0, 0);
  }, [data, lags.length, rows]);
  const auto = !data.pair.includes("-");
  const coda = data.coda_s;
  const marks = coda.length === 2 ? (auto ? [coda[0]!, coda[1]!] : [-coda[1]!, -coda[0]!, coda[0]!, coda[1]!]) : [];
  const empty = data.windows.filter((w) => w === 0).length;
  const ticks = [lag0, lag0 / 2, 0, lag1 / 2, lag1].filter((v, i, a) => a.indexOf(v) === i);
  return (
    <div ref={ref} className="min-w-0">
      <div className="flex">
        <svg width={L} height={H} aria-hidden className="shrink-0">
          {data.days.map((d, i) =>
            i % Math.max(1, Math.ceil(16 / rowH)) === 0 ? (
              <text key={d} x={L - 4} y={i * rowH + rowH / 2 + 4} fontSize={12} textAnchor="end" fill="var(--c-fg-subtle)">
                {d.slice(5)}
              </text>
            ) : null,
          )}
        </svg>
        <div className="relative" style={{ width: W, height: H }}>
          <canvas
            ref={canvas}
            role="img"
            aria-label={t("ccfAria", { pair: data.pair, n: rows, first: dayText(data.days[0]), last: dayText(data.days.at(-1)), empty, lag: num(lag1, 0) })}
            style={{ width: W, height: H, imageRendering: "pixelated" }}
            className="block rounded-sm bg-surface-2"
          />
          <svg width={W} height={H} aria-hidden className="pointer-events-none absolute inset-0">
            {marks.map((m, i) => (
              <line key={i} x1={x(m)} x2={x(m)} y1={0} y2={H} stroke="var(--c-fg)" strokeDasharray="4 3" strokeWidth={1} />
            ))}
            {marks.length >= 2 && (
              <text x={x(marks.at(-1)!) - 3} y={12} fontSize={12} textAnchor="end" fill="var(--c-fg)">
                {t("coda")}
              </text>
            )}
          </svg>
        </div>
      </div>
      <svg width={W + L} height={AXIS} aria-hidden className="block">
        {ticks.map((v) => (
          <text key={v} x={L + x(v)} y={12} fontSize={12} textAnchor={v === lag0 ? "start" : v === lag1 ? "end" : "middle"} fill="var(--c-fg-muted)">
            {num(v, 0)} s
          </text>
        ))}
      </svg>
    </div>
  );
}

/** The colours and the coda window, for under the heatmap. */
export function CcfKey({ data }: { data: Ccf }) {
  const t = useFT();
  const empty = data.windows.filter((w) => w === 0).length;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span>−1</span>
      <span aria-hidden className="h-2.5 w-28 rounded-sm" style={{ background: "linear-gradient(to right, rgb(47,75,196), rgb(245,246,250), rgb(179,38,30))" }} />
      <span>+1</span>
      <span>{t("ccfKey", { a: num(data.coda_s[0], 0), b: num(data.coda_s[1], 0) })}</span>
      {empty > 0 && <span>{t("ccfEmpty", { n: empty })}</span>}
    </div>
  );
}
