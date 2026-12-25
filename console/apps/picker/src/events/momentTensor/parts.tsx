/** Pieces of the moment tensor view: the signed decomposition bars and the observed vs synthetic waveforms. */
import { formatNumber } from "@openkaldera/app-sdk";
import type { Fit } from "../../api";

/** ISO and CLVD from −1 to 1 around zero, DC from 0 to 1; |ISO| + |CLVD| + DC = 1. */
export function DecompositionBars({ iso, clvd, dc, labels }: { iso: number; clvd: number; dc: number; labels: { iso: string; clvd: string; dc: string; title: string } }) {
  const W = 140;
  const rows: { key: string; label: string; v: number; signed: boolean; color: string }[] = [
    { key: "iso", label: labels.iso, v: iso, signed: true, color: "var(--c-warn)" },
    { key: "clvd", label: labels.clvd, v: clvd, signed: true, color: "var(--c-teal)" },
    { key: "dc", label: labels.dc, v: dc, signed: false, color: "var(--c-accent)" },
  ];
  return (
    <dl aria-label={labels.title} className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1 text-xs">
      {rows.map((r) => {
        const zero = r.signed ? W / 2 : 0;
        const span = r.signed ? W / 2 : W;
        const len = Math.min(1, Math.abs(r.v)) * span;
        const x = r.v < 0 ? zero - len : zero;
        return (
          <div key={r.key} className="contents">
            <dt className="font-semibold text-fg">{r.label}</dt>
            <dd className="min-w-0">
              <svg aria-hidden viewBox={`0 0 ${W} 10`} preserveAspectRatio="none" className="block h-2.5 w-full">
                <rect x={0} y={0} width={W} height={10} rx={2} fill="var(--c-surface-2)" />
                <rect x={x} y={1} width={Math.max(len, 0.5)} height={8} rx={1.5} fill={r.color} />
                {r.signed && <line x1={W / 2} x2={W / 2} y1={0} y2={10} stroke="var(--c-fg-muted)" strokeWidth={1} />}
              </svg>
            </dd>
            <dd className="text-right font-mono tabular-nums text-fg">{`${r.v > 0 && r.signed ? "+" : r.v < 0 ? "−" : ""}${formatNumber(Math.abs(r.v) * 100, { maximumFractionDigits: 0 })}%`}</dd>
          </div>
        );
      })}
    </dl>
  );
}

const COMPONENTS = ["Z", "R", "T"] as const;

/** An SVG path of samples scaled by `peak` into a w × h box. */
function wavePath(y: number[], w: number, h: number, peak: number, shift = 0): string {
  if (!y.length || peak <= 0) return "";
  const step = w / Math.max(1, y.length - 1);
  let d = "";
  for (let i = 0; i < y.length; i++) {
    const x = shift + i * step;
    if (x < 0 || x > w) continue;
    d += `${d ? "L" : "M"}${x.toFixed(1)},${(h / 2 - (y[i]! / peak) * (h / 2) * 0.9).toFixed(1)}`;
  }
  return d;
}

/**
 * Per station a row and per component a column: the observed displacement (solid) and the synthetic (accent), each
 * pair on its own scale, with its variance reduction and the time shift applied.
 */
export function WaveformFits({ fits, labelOf, text }: { fits: Fit[]; labelOf: (sid: string) => string; text: { title: string; observed: string; synthetic: string; vr: (v: string) => string; shift: (s: string) => string; trace: (station: string, component: string, vr: string, shift: string) => string } }) {
  const stations = [...new Set(fits.map((f) => f.sid))];
  const w = 150;
  const h = 40;
  return (
    <figure className="m-0">
      <figcaption className="mb-1 flex flex-wrap items-center gap-3 text-xs text-fg-muted">
        <span className="font-semibold text-fg">{text.title}</span>
        <span className="inline-flex items-center gap-1">
          <svg aria-hidden width={16} height={6}><line x1={0} x2={16} y1={3} y2={3} stroke="var(--c-fg)" strokeWidth={1.5} /></svg>
          {text.observed}
        </span>
        <span className="inline-flex items-center gap-1">
          <svg aria-hidden width={16} height={6}><line x1={0} x2={16} y1={3} y2={3} stroke="var(--c-accent)" strokeWidth={1.5} /></svg>
          {text.synthetic}
        </span>
      </figcaption>
      <div className="overflow-x-auto">
        <table className="w-full border-separate border-spacing-x-1 text-xs">
          <thead>
            <tr className="text-fg-muted">
              <th scope="col" className="text-left font-normal"><span className="sr-only">{text.title}</span></th>
              {COMPONENTS.map((c) => (
                <th key={c} scope="col" className="font-semibold">{c}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {stations.map((sid) => (
              <tr key={sid}>
                <th scope="row" className="whitespace-nowrap pr-1 text-left font-medium text-fg">{labelOf(sid)}</th>
                {COMPONENTS.map((c) => {
                  const f = fits.find((x) => x.sid === sid && x.component === c);
                  if (!f) return <td key={c} className="text-center text-fg-subtle">–</td>;
                  const peak = Math.max(1e-30, ...f.observed.map(Math.abs), ...f.synthetic.map(Math.abs));
                  const vr = f.variance_reduction == null ? "–" : `${formatNumber(Math.round(f.variance_reduction))}%`;
                  const shift = `${f.time_shift_s >= 0 ? "+" : "−"}${formatNumber(Math.abs(f.time_shift_s), { maximumFractionDigits: 2 })} s`;
                  return (
                    <td key={c} className="min-w-[150px] align-top">
                      <svg role="img" aria-label={text.trace(labelOf(sid), c, vr, shift)} viewBox={`0 0 ${w} ${h}`} className="block h-10 w-full rounded bg-surface-2">
                        <line x1={0} x2={w} y1={h / 2} y2={h / 2} stroke="var(--c-line)" strokeWidth={0.5} />
                        <path d={wavePath(f.observed, w, h, peak)} fill="none" stroke="var(--c-fg)" strokeWidth={1} />
                        <path d={wavePath(f.synthetic, w, h, peak)} fill="none" stroke="var(--c-accent)" strokeWidth={1.25} />
                      </svg>
                      <div className="flex justify-between font-mono tabular-nums text-fg-muted">
                        <span className={f.variance_reduction != null && f.variance_reduction < 50 ? "text-warn" : undefined}>{text.vr(vr)}</span>
                        <span>{text.shift(shift)}</span>
                      </div>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </figure>
  );
}
