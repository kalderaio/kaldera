import type { Result } from "../api/schemas";
import { num, sec, short, useFT } from "../shared/frame";
import { linePath, TimeLanes, yScale, YTicks, type Lane } from "../visual/TimeLanes";

export const METHOD_COLOR: Record<string, string> = { linear: "var(--c-accent)", mle: "var(--c-teal)" };
const color = (m: string) => METHOD_COLOR[m] ?? "var(--c-info)";

/** The time axis a result needs: its bins, and the forecast windows and observed failure after them (at most three
 * spans of data beyond). */
export function resultExtent(r: Result): [number, number, number] {
  const bt = (r.bins?.t ?? []).map(sec);
  const t0 = bt[0] ?? sec(r.reference_time ?? new Date().toISOString());
  const step = bt.length > 1 ? bt[1]! - bt[0]! : 3600;
  const dataEnd = (bt.at(-1) ?? t0) + step;
  const after = [r.observed_tf, ...Object.values(r.fits).flatMap((f) => (f.ok ? [f.tf, f.hi ?? f.lo] : []))].filter((v): v is string => !!v).map(sec);
  const cap = dataEnd + 3 * (dataEnd - t0);
  const t1 = Math.min(cap, Math.max(dataEnd, ...after));
  return [t0, t1 + (t1 - t0) * 0.04, dataEnd];
}

export const MIN_INVERSE = 160;
const HIND_ROW = 6;
/** Room for a label after its line; with less, it goes before the line. */
const LABEL_W = 150;
/** The time axis and up to two lines of legend. */
const AROUND = 64;

/** The plot's whole height when the inverse rate itself gets `inverse` pixels. */
export function plotHeight(r: Result, inverse: number): number {
  const n = Object.keys(r.fits).reduce((s, m) => s + (r.skill[m]?.hindcasts?.length ?? 0), 0);
  return inverse + (n ? n * HIND_ROW + 10 : 0) + AROUND;
}

/** The inverse rate as points, each method's fitted curve to its failure time, the forecast windows (open-ended to
 * the edge) and the observed failure; below, the hindcast forecasts by cut time. */
export function InversePlot({ r, height }: { r: Result; height: number }) {
  const t = useFT();
  const [t0, t1, dataEnd] = resultExtent(r);
  const bt = (r.bins?.t ?? []).map(sec);
  const inv = r.bins?.inverse ?? [];
  const from = r.fit_from ? sec(r.fit_from) : t0;
  const methods = Object.keys(r.fits);
  const curveVals = methods.flatMap((m) => r.curves[m]?.inverse ?? []);
  const unitInv = r.counts ? t("invUnitCounts") : t("invUnit", { unit: r.unit });
  const okFits = methods.map((m) => r.fits[m]!).filter((f) => f.ok);
  const invAria = t("invAria", {
    n: inv.filter((v) => v !== null).length,
    fits: okFits.length ? okFits.map((f) => t("invAriaFit", { method: t(f.method === "mle" ? "method_mle" : "method_linear"), tf: short(f.tf), lo: short(f.lo), hi: f.hi ? short(f.hi) : t("openEnded") })).join("; ") : t("noOkFit"),
  });
  const hind = methods.flatMap((m) => (r.skill[m]?.hindcasts ?? []).map((h) => ({ m, ...h })));
  const lanes: Lane[] = [
    {
      id: "inverse",
      label: (
        <span className="flex flex-col gap-0.5">
          <span className="font-medium text-fg">{t("inverseRate")}</span>
          <span>{unitInv}</span>
        </span>
      ),
      height: Math.max(MIN_INVERSE, height - plotHeight(r, 0)),
      aria: invAria,
      draw: (x, w, h) => {
        const { y, ticks } = yScale([...inv, ...curveVals, 0], h, { pad: 12, zero: true });
        const yb = y(0);
        return (
          <g>
            <rect x={x(from)} y={0} width={Math.max(0, x(dataEnd) - x(from))} height={h} fill="var(--c-accent)" opacity={0.05} />
            <YTicks ticks={ticks} y={y} w={w} />
            {okFits.map((f) => {
              const lo = f.lo ? x(sec(f.lo)) : x(sec(f.tf!));
              const hi = f.hi ? x(sec(f.hi)) : w;
              return <rect key={`w-${f.method}`} x={lo} y={0} width={Math.max(2, hi - lo)} height={h} fill={color(f.method)} opacity={0.13} />;
            })}
            <line x1={x(dataEnd)} x2={x(dataEnd)} y1={0} y2={h} stroke="var(--c-fg-subtle)" strokeDasharray="2 3" />
            <text x={x(dataEnd) - 3} y={12} fontSize={12} textAnchor="end" fill="var(--c-fg-muted)">
              {t("dataEnd")}
            </text>
            {bt.map((v, i) => {
              const val = inv[i];
              if (val === null || val === undefined) return null;
              return <circle key={i} cx={x(v)} cy={y(val)} r={2.5} fill={v >= from ? "var(--c-fg)" : "var(--c-fg-subtle)"} opacity={v >= from ? 0.85 : 0.45} />;
            })}
            {methods.map((m) => {
              const c = r.curves[m];
              return c ? <path key={`c-${m}`} d={linePath(c.t.map(sec), c.inverse, x, y)} fill="none" stroke={color(m)} strokeWidth={2} /> : null;
            })}
            {okFits.map((f, i) => {
              const at = x(sec(f.tf!));
              const left = at > w - LABEL_W;
              return (
                <g key={`tf-${f.method}`}>
                  <line x1={at} x2={at} y1={0} y2={yb} stroke={color(f.method)} strokeWidth={2} strokeDasharray="5 3" />
                  <text x={left ? at - 4 : at + 4} y={28 + i * 15} textAnchor={left ? "end" : "start"} fontSize={12} fill={color(f.method)}>
                    {t("tfMark", { method: f.method === "mle" ? "MLE" : t("method_linear") })}
                  </text>
                </g>
              );
            })}
            {r.observed_tf && (
              <g>
                <line x1={x(sec(r.observed_tf))} x2={x(sec(r.observed_tf))} y1={0} y2={h} stroke="var(--c-bad)" strokeWidth={2} />
                <text x={x(sec(r.observed_tf)) + (x(sec(r.observed_tf)) > w - LABEL_W ? -4 : 4)} y={h - 8} textAnchor={x(sec(r.observed_tf)) > w - LABEL_W ? "end" : "start"} fontSize={12} fill="var(--c-bad)">
                  {t("observedMark")}
                </text>
              </g>
            )}
            <line x1={0} x2={w} y1={yb} y2={yb} stroke="var(--c-fg-muted)" strokeWidth={1} />
          </g>
        );
      },
    },
  ];
  if (hind.length) {
    const row = HIND_ROW;
    lanes.push({
      id: "hindcasts",
      label: (
        <span className="flex flex-col gap-0.5">
          <span className="font-medium text-fg">{t("hindcasts")}</span>
          <span>{t("hindcastsHint")}</span>
        </span>
      ),
      height: hind.length * row + 10,
      aria: t("hindAria", { n: hind.length }),
      draw: (x, w) => (
        <g>
          {hind.map((h, i) => {
            const yy = 5 + i * row;
            const c = color(h.m);
            // An early hindcast can point past the plot's end.
            const at = (iso: string) => Math.min(w, x(sec(iso)));
            const cut = h.cut ? at(h.cut) : null;
            const lo = h.lo ? at(h.lo) : h.tf ? at(h.tf) : null;
            const hi = h.hi ? at(h.hi) : w;
            return (
              <g key={i}>
                {cut !== null && <circle cx={cut} cy={yy} r={2.5} fill="var(--c-fg-muted)" />}
                {cut !== null && lo !== null && <line x1={cut} x2={lo} y1={yy} y2={yy} stroke="var(--c-line)" strokeWidth={1} />}
                {lo !== null && <line x1={lo} x2={hi} y1={yy} y2={yy} stroke={c} strokeWidth={3} opacity={0.55} strokeLinecap="round" />}
                {h.tf && x(sec(h.tf)) <= w && <line x1={x(sec(h.tf))} x2={x(sec(h.tf))} y1={yy - 3} y2={yy + 3} stroke={c} strokeWidth={2} />}
              </g>
            );
          })}
          {r.observed_tf && <line x1={x(sec(r.observed_tf))} x2={x(sec(r.observed_tf))} y1={0} y2={hind.length * row + 10} stroke="var(--c-bad)" strokeWidth={1.5} />}
        </g>
      ),
    });
  }
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <TimeLanes t0={t0} t1={t1} lanes={lanes} />
      <ul className="flex flex-wrap gap-x-[var(--d-gap)] gap-y-1 text-xs text-fg-muted" aria-label={t("legend")}>
        <li className="flex items-center gap-1.5"><span aria-hidden className="size-2 rounded-full bg-fg" />{t("lgInverse")}</li>
        {methods.map((m) => (
          <li key={m} className="flex items-center gap-1.5">
            <span aria-hidden className="h-0.5 w-4" style={{ background: color(m) }} />
            {t(m === "mle" ? "method_mle" : "method_linear")}
            {r.fits[m]?.ok ? ` · ${t("lgWindow")}` : ""}
          </li>
        ))}
        {r.observed_tf && <li className="flex items-center gap-1.5"><span aria-hidden className="h-3 w-0.5 bg-bad" />{t("observedMark")} {short(r.observed_tf)}</li>}
        <li className="flex items-center gap-1.5"><span aria-hidden className="h-3 w-4 bg-accent/10" />{t("lgFitWindow")}</li>
        {r.unit && <li>{t("rateUnitNote", { unit: r.counts ? t("eventsPerHour") : r.unit, n: num(inv.filter((v) => v !== null).length) })}</li>}
      </ul>
    </div>
  );
}
