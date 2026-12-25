import { useState } from "react";
import { Play } from "lucide-react";
import { Button, ErrorState, Field, Input, Select, StatTile } from "@openkaldera/ui";
import { useBacktest } from "../api/client";
import type { Backtest as Result, Criterion } from "../api/schemas";
import { hoursText, isoDay, num, sec, short, useFT, when } from "../shared/frame";
import { runs } from "../shared/rules";
import { inputText, measureText, opText } from "../shared/text";
import { linePath, TimeLanes, yScale, YTicks, type Lane } from "../visual/TimeLanes";

const STEPS = [300, 900, 3600, 3 * 3600, 6 * 3600, 86400] as const;
const DAY = 86_400_000;

/** Replays the draft rule over past data: one aligned panel per condition and the fired band on top. */
export function Backtest({ volcano, rule, blocked, unitOf }: { volcano: string; rule: Criterion; blocked?: string; unitOf: (kind: string) => string }) {
  const t = useFT();
  const [start, setStart] = useState(() => isoDay(Date.now() - 30 * DAY));
  const [end, setEnd] = useState(() => isoDay(Date.now()));
  const [step, setStep] = useState<number>(3600);
  const bt = useBacktest();
  const endMs = Math.min(Date.parse(`${end}T00:00:00Z`) + DAY, Date.now());
  const startMs = Date.parse(`${start}T00:00:00Z`);
  const steps = (endMs - startMs) / 1000 / step;
  const rangeBad = !(startMs < endMs) || endMs - startMs > 366 * DAY ? t("btRangeBad") : steps > 20000 ? t("btTooManySteps") : undefined;
  const why = blocked ?? rangeBad;
  const run = () => bt.mutate({ volcano, rule, start: new Date(startMs).toISOString(), end: new Date(endMs).toISOString(), step_s: step });
  return (
    <div className="flex flex-col gap-3">
      <form
        className="flex flex-wrap items-end gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (!why) run();
        }}
      >
        <div className="w-40">
          <Field label={t("btFrom")}>
            <Input type="date" value={start} max={end} onChange={(e) => setStart(e.target.value)} />
          </Field>
        </div>
        <div className="w-40">
          <Field label={t("btTo")}>
            <Input type="date" value={end} min={start} onChange={(e) => setEnd(e.target.value)} />
          </Field>
        </div>
        <div className="w-36">
          <Field label={t("btStep")}>
            <Select value={String(step)} onChange={(e) => setStep(Number(e.target.value))} options={STEPS.map((s) => ({ value: String(s), label: hoursText(t, s / 3600) }))} />
          </Field>
        </div>
        <Button type="submit" variant="primary" loading={bt.isPending} disabled={!!why} disabledReason={why}>
          <Play aria-hidden className="size-4" />
          {t("btRun")}
        </Button>
        <p className="text-xs text-fg-muted">{t("btHint")}</p>
      </form>
      {bt.error ? <ErrorState error={bt.error} onRetry={run} /> : bt.data ? <BacktestResult r={bt.data} rule={rule} unitOf={unitOf} /> : null}
    </div>
  );
}

function BacktestResult({ r, rule, unitOf }: { r: Result; rule: Criterion; unitOf: (kind: string) => string }) {
  const t = useFT();
  const ts = r.times.map(sec);
  const t0 = sec(r.start);
  const t1 = sec(r.end);
  const half = r.step_s / 2;
  const span = (a: number, b: number, x: (v: number) => number) => ({ x: x((ts[a] ?? t0) - half), w: Math.max(1, x((ts[b] ?? t1) + half) - x((ts[a] ?? t0) - half)) });
  const lanes: Lane[] = [
    {
      id: "fired",
      label: <span className="font-medium text-fg">{t("btFired")}</span>,
      height: 30,
      aria: t("btFiredAria", { n: r.summary.episodes, h: num(r.summary.hours_firing, 1) }),
      draw: (x, w, h) => (
        <g>
          <rect x={0} y={4} width={w} height={h - 8} fill="var(--c-surface-2)" />
          {runs(r.fired).map(([a, b], i) => {
            const s = span(a, b, x);
            return (
              <g key={i}>
                <rect x={s.x} y={4} width={s.w} height={h - 8} fill="var(--c-bad)" opacity={0.85} />
                {s.w > 18 && (
                  <text x={s.x + s.w / 2} y={h / 2 + 4} fontSize={12} textAnchor="middle" fill="var(--c-bad-fg)">
                    {i + 1}
                  </text>
                )}
              </g>
            );
          })}
        </g>
      ),
    },
    ...rule.conditions.map((c, i): Lane => {
      const bc = r.conditions[i];
      const unit = c.measure === "count" ? t("eventsUnit") : c.measure === "ratio" ? "×" : unitOf(c.input.kind);
      const vals = bc?.values ?? [];
      const met = bc?.met ?? [];
      const sts = (bc?.series.t ?? []).map(sec);
      const svs = bc?.series.v ?? [];
      const metSteps = met.filter(Boolean).length;
      const fin = vals.filter((v): v is number => v !== null);
      const peak = fin.length ? (c.op.startsWith("<") ? Math.min(...fin) : Math.max(...fin)) : null;
      return {
        id: `c${i}`,
        label: (
          <span className="flex flex-col gap-0.5">
            <span className="font-medium text-fg">{t("conditionN", { n: i + 1 })}</span>
            <span className="line-clamp-3">{inputText(t, c)}</span>
            <span className="line-clamp-2">{measureText(t, c, unitOf(c.input.kind))}</span>
          </span>
        ),
        height: 116,
        aria: bc?.error
          ? t("btLaneError", { n: i + 1, error: bc.error })
          : t("btLaneAria", { n: i + 1, what: `${inputText(t, c)} ${measureText(t, c, unitOf(c.input.kind))}`, met: metSteps, steps: ts.length, peak: num(peak, 2) }),
        draw: (x, w, h) => {
          if (bc?.error)
            return (
              <text x={8} y={h / 2} fontSize={12} fill="var(--c-bad)">
                {t("btSourceError", { error: bc.error })}
              </text>
            );
          const sIn = yScale(svs, h, { pad: 10, zero: (bc?.series.bin_s ?? 0) > 0 });
          const sV = yScale([...vals, c.value], h, { pad: 10 });
          return (
            <g>
              {runs(met).map(([a, b], k) => {
                const s = span(a, b, x);
                return <rect key={k} x={s.x} y={0} width={s.w} height={h} fill="var(--c-warn)" opacity={0.16} />;
              })}
              <YTicks ticks={sV.ticks} y={sV.y} w={w} unit={unit} />
              <path d={linePath(sts, svs, x, sIn.y)} fill="none" stroke="var(--c-fg-subtle)" strokeWidth={1} opacity={0.55} />
              <line x1={0} x2={w} y1={sV.y(c.value)} y2={sV.y(c.value)} stroke="var(--c-bad)" strokeWidth={1.5} strokeDasharray="6 3" />
              <text x={w - 4} y={sV.y(c.value) - 3} fontSize={12} textAnchor="end" fill="var(--c-bad)">
                {opText(c.op)} {num(c.value, 3)}
              </text>
              <path d={linePath(ts, vals, x, sV.y)} fill="none" stroke="var(--c-accent)" strokeWidth={1.75} />
            </g>
          );
        },
      };
    }),
  ];
  return (
    <div className="flex flex-col gap-3">
      <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
        <StatTile label={t("btEpisodes")} value={num(r.summary.episodes)} tone={r.summary.episodes ? "bad" : "ok"} />
        <StatTile label={t("btHoursFiring")} value={num(r.summary.hours_firing, 1)} hint={t("btOfHours", { n: num(((t1 - t0) / 3600), 0) })} />
        <StatTile label={t("btFirst")} value={<span className="text-base">{when(r.summary.first_fired_at)}</span>} />
        <StatTile label={t("btLast")} value={<span className="text-base">{when(r.summary.last_fired_at)}</span>} />
      </div>
      <TimeLanes t0={t0} t1={t1} lanes={lanes} />
      <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-fg-muted" aria-label={t("legend")}>
        <li className="flex items-center gap-1.5"><span aria-hidden className="h-0.5 w-4 bg-accent" />{t("lgMeasured")}</li>
        <li className="flex items-center gap-1.5"><span aria-hidden className="h-0.5 w-4 border-t-2 border-dashed border-bad" />{t("lgThreshold")}</li>
        <li className="flex items-center gap-1.5"><span aria-hidden className="h-3 w-4 bg-warn/20" />{t("lgHolds")}</li>
        <li className="flex items-center gap-1.5"><span aria-hidden className="h-0.5 w-4 bg-fg-subtle/60" />{t("lgInput")}</li>
        <li className="flex items-center gap-1.5"><span aria-hidden className="h-3 w-4 bg-bad" />{t("lgFired")}</li>
      </ul>
      {r.episodes.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <caption className="sr-only">{t("btEpisodesTable", { n: r.episodes.length })}</caption>
            <thead className="text-xs text-fg-muted">
              <tr>
                <th scope="col" className="px-2 py-1 text-start">#</th>
                <th scope="col" className="px-2 py-1 text-start">{t("epStart")}</th>
                <th scope="col" className="px-2 py-1 text-start">{t("epEnd")}</th>
                <th scope="col" className="px-2 py-1 text-end">{t("epLength")}</th>
                <th scope="col" className="px-2 py-1 text-end">{t("epPeak")}</th>
              </tr>
            </thead>
            <tbody>
              {r.episodes.map((e, i) => (
                <tr key={e.start} className="border-t border-line">
                  <td className="px-2 py-1 tabular-nums">{i + 1}</td>
                  <td className="px-2 py-1">{short(e.start)}</td>
                  <td className="px-2 py-1">{e.end ? short(e.end) : t("ongoing")}</td>
                  <td className="px-2 py-1 text-end tabular-nums">{hoursText(t, (e.steps * r.step_s) / 3600)}</td>
                  <td className="px-2 py-1 text-end tabular-nums">{t("peakOf", { k: e.peak, n: rule.conditions.length })}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
