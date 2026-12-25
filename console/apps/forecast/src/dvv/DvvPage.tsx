import { useState } from "react";
import { Link, useSearchParams } from "react-router";
import { RefreshCcw, Waves } from "lucide-react";
import clsx from "clsx";
import { useNotify } from "@kalderaio/app-sdk";
import { Button, ChartStack, ConfirmDialog, EmptyState, ErrorState, Field, Input, Loading, Select, type StackedChart } from "@kalderaio/ui";
import { useCcf, useDvv, usePairs, useRecompute, useSeismicity, useTilt, useTiltStations } from "../api/client";
import type { DvvSeries, Pair, Seismicity, TiltSeries, Volcano } from "../api/schemas";
import { dayText, FcWorkspace, isoDay, NOISE, num, sec, seriesColor, useFcPermissions, useFT, useVolcano } from "../shared/frame";
import { bandPath, fitLanes, linePath, TimeLanes, yScale, YTicks, type Lane } from "../visual/TimeLanes";
import { CcfHeatmap, CcfKey } from "./CcfHeatmap";

const DAY = 86_400_000;
const SPANS = [30, 90, 180, 365] as const;
const QUAKE_COLORS = ["var(--c-accent)", "var(--c-teal)", "var(--c-warn)", "var(--c-info)", "var(--c-fg-subtle)"];
/** The lanes at their own heights with the time axis: what small screens get. */
const STACK_HEIGHT = 440;
const link = "text-link hover:underline";

/** The days shown, kept in the address. */
function useDays() {
  const [params, setParams] = useSearchParams();
  const days = SPANS.find((d) => String(d) === params.get("days")) ?? 90;
  const set = (d: string) => {
    const p = new URLSearchParams(params);
    p.set("days", d);
    setParams(p, { replace: true });
  };
  return [days, set] as const;
}

export function DvvPage() {
  const t = useFT();
  const { volcano } = useVolcano();
  if (volcano?.noise.enabled) return <Dvv key={volcano.id} volcano={volcano} />;
  return (
    <FcWorkspace title={t("dvvTitle")}>
      {volcano && (
        <EmptyState
          icon={Waves}
          title={t("noiseOffTitle")}
          description={t("noiseOffBody", { volcano: volcano.display_name })}
          headingLevel={2}
          action={<Link to="/settings/volcanoes" className={link}>{t("openVolcanoSettings")}</Link>}
        />
      )}
    </FcWorkspace>
  );
}

function Dvv({ volcano }: { volcano: Volcano }) {
  const t = useFT();
  const [days, setDays] = useDays();
  const [now] = useState(() => Date.now());
  const start = isoDay(now - days * DAY);
  const end = isoDay(now);
  const startIso = `${start}T00:00:00Z`;
  const endIso = new Date(now).toISOString();
  const dvv = useDvv(volcano.id, start, end);
  const pairs = usePairs(volcano.id);
  const quakes = useSeismicity(volcano.id, startIso, endIso, "day");
  const tiltSt = useTiltStations(volcano.id);
  const [tiltPick, setTiltPick] = useState<string | null>(null);
  const tiltStation = tiltPick ?? tiltSt.data?.[0] ?? null;
  const tilt = useTilt(volcano.id, tiltStation, startIso, endIso);
  const [shown, setShown] = useState<Set<string> | null>(null);
  const [enlarged, setEnlarged] = useState<string | null>(null);
  const allPairs = volcano.noise.pairs;
  const on = shown ?? new Set(allPairs.length <= 4 ? allPairs : []);
  const [ccfPair, setCcfPair] = useState<string | null>(null);
  const pair = ccfPair ?? allPairs[0] ?? null;
  const ccf = useCcf(volcano.id, pair, start, end);
  const toggle = (p: string) => {
    const next = new Set(on);
    if (next.has(p)) next.delete(p);
    else next.add(p);
    setShown(next);
  };
  const charts: StackedChart[] = [
    {
      id: "stack",
      title: t("dvvStackTitle"),
      weight: 2,
      minHeight: 300,
      fallback: STACK_HEIGHT,
      actions: (
        <div className="flex flex-wrap items-center gap-2">
          <div role="group" aria-label={t("pairsShown")} className="flex flex-wrap gap-1.5">
            {allPairs.map((p, i) => (
              <button
                key={p}
                type="button"
                aria-pressed={on.has(p)}
                onClick={() => toggle(p)}
                className={clsx("flex items-center gap-1 rounded border px-1.5 py-0.5 font-mono text-xs", on.has(p) ? "border-accent bg-accent-soft text-fg" : "border-line text-fg-muted hover:text-fg")}
              >
                <span aria-hidden className="h-0.5 w-3" style={{ background: seriesColor(i + 1) }} />
                {p}
              </button>
            ))}
          </div>
          {(tiltSt.data?.length ?? 0) > 1 && (
            <Select aria-label={t("tiltStation")} width="auto" value={tiltStation ?? ""} onChange={(e) => setTiltPick(e.target.value)} options={(tiltSt.data ?? []).map((s) => ({ value: s, label: s }))} />
          )}
        </div>
      ),
      footer: dvv.data && t("dvvKey", { stack: dvv.data.stack_days }),
      render: (h) =>
        dvv.error ? (
          <ErrorState error={dvv.error} onRetry={() => void dvv.refetch()} />
        ) : !dvv.data ? (
          <Loading label={t("loading")} />
        ) : (
          <Stack height={h} s={dvv.data} on={on} allPairs={allPairs} t0={sec(startIso)} t1={now / 1000} quakes={quakes.data} quakesError={quakes.error} tilt={tilt.data} tiltError={tilt.error ?? tiltSt.error} tiltStation={tiltStation} />
        ),
    },
    {
      id: "ccf",
      title: t("ccfTitle"),
      minHeight: 150,
      fallback: 320,
      actions: allPairs.length > 1 ? <Select aria-label={t("pair")} width="auto" value={pair ?? ""} onChange={(e) => setCcfPair(e.target.value)} options={allPairs.map((p) => ({ value: p, label: p }))} /> : undefined,
      footer: ccf.data && ccf.data.days.length > 0 ? <CcfKey data={ccf.data} /> : undefined,
      render: (h) =>
        !pair ? (
          <p className="text-sm text-fg-muted">{t("noPairs")}</p>
        ) : ccf.error ? (
          <ErrorState error={ccf.error} onRetry={() => void ccf.refetch()} />
        ) : !ccf.data ? (
          <Loading label={t("loading")} />
        ) : ccf.data.days.length === 0 ? (
          <p className="text-sm text-fg-muted">{t("ccfNone")}</p>
        ) : (
          <CcfHeatmap data={ccf.data} height={h} />
        ),
    },
  ];
  return (
    <FcWorkspace
      title={t("dvvTitle")}
      actions={<Select aria-label={t("span")} width="auto" value={String(days)} onChange={(e) => setDays(e.target.value)} options={SPANS.map((d) => ({ value: String(d), label: t("lastDays", { n: d }) }))} />}
      side={{
        label: t("pairsTitle"),
        storageKey: "forecast.dvv.pairs",
        children: (
          <div className="flex flex-col gap-[var(--d-gap-s)]">
            {pairs.error ? <ErrorState error={pairs.error} onRetry={() => void pairs.refetch()} /> : !pairs.data ? <Loading label={t("loading")} /> : <PairList pairs={pairs.data.pairs} lookback={volcano.noise.lookback_days} selected={pair} onSelect={setCcfPair} />}
            <p className="text-xs text-fg-muted">
              {t("noiseSummary", { channel: volcano.noise.channel, lo: num(volcano.noise.band_hz[0], 2), hi: num(volcano.noise.band_hz[1], 2), stack: volcano.noise.stack_days, ref: volcano.noise.reference_days || t("allDays") })}{" "}
              {volcano.last_pass ? t("lastPass", { days: volcano.last_pass.days, empty: volcano.last_pass.empty, s: num(volcano.last_pass.seconds, 1) }) : ""}{" "}
              <Link to="/settings/volcanoes" className={link}>
                {t("editNoise")}
              </Link>
            </p>
            <div>
              <Recompute volcano={volcano} />
            </div>
          </div>
        ),
      }}
    >
      <ChartStack charts={charts} enlarged={enlarged} onEnlarge={setEnlarged} />
    </FcWorkspace>
  );
}

function Stack({ height, s, on, allPairs, t0, t1, quakes, quakesError, tilt, tiltError, tiltStation }: {
  height: number;
  s: DvvSeries;
  on: Set<string>;
  allPairs: string[];
  t0: number;
  t1: number;
  quakes?: Seismicity;
  quakesError: unknown;
  tilt?: TiltSeries;
  tiltError: unknown;
  tiltStation: string | null;
}) {
  const t = useFT();
  const ts = s.t.map(sec);
  const lo = s.dvv.map((v, i) => v - (s.err[i] ?? 0));
  const hi = s.dvv.map((v, i) => v + (s.err[i] ?? 0));
  const shownPairs = s.pairs.filter((p) => on.has(p.pair));
  const dayW = (x: (v: number) => number) => Math.max(1, x(86400) - x(0) - 1);
  const missing = (msg: string) => (_x: (v: number) => number, _w: number, h: number) => (
    <text x={8} y={h / 2 + 4} fontSize={12} fill="var(--c-fg-muted)">
      {msg}
    </text>
  );
  const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
  const lanes: Lane[] = [
    {
      id: "dvv",
      label: (
        <span className="flex flex-col gap-0.5">
          <span className="font-medium text-fg">dv/v</span>
          <span>%</span>
        </span>
      ),
      height: 170,
      aria: ts.length ? t("dvvAria", { n: ts.length, first: dayText(s.t[0]), last: dayText(s.t.at(-1)), v: num(s.dvv.at(-1), 3), pairs: shownPairs.length }) : t("dvvNoData"),
      draw: ts.length
        ? (x, w, h) => {
            const { y, ticks } = yScale([...lo, ...hi, 0, ...shownPairs.flatMap((p) => p.dvv)], h, { pad: 10 });
            return (
              <g>
                <YTicks ticks={ticks} y={y} w={w} />
                <line x1={0} x2={w} y1={y(0)} y2={y(0)} stroke="var(--c-fg-muted)" strokeWidth={0.75} />
                <path d={bandPath(ts, lo, hi, x, y)} fill="var(--c-accent)" opacity={0.15} />
                {shownPairs.map((p) => (
                  <path key={p.pair} d={linePath(p.t.map(sec), p.dvv, x, y)} fill="none" stroke={seriesColor(allPairs.indexOf(p.pair) + 1)} strokeWidth={1.25} opacity={0.85} />
                ))}
                <path d={linePath(ts, s.dvv, x, y)} fill="none" stroke="var(--c-accent)" strokeWidth={2} />
              </g>
            );
          }
        : missing(t("dvvNoData")),
    },
    {
      id: "cc",
      label: <span className="font-medium text-fg">{t("coherence")}</span>,
      height: 56,
      aria: t("ccAria", { min: num(Math.min(...s.cc), 2), max: num(Math.max(...s.cc), 2) }),
      draw: (x, w, h) => {
        const y = (v: number) => 4 + (1 - v) * (h - 8);
        return (
          <g>
            <YTicks ticks={[0, 1]} y={y} w={w} />
            {ts.map((v, i) => (
              <rect key={i} x={x(v) - dayW(x) / 2} y={y(Math.max(0, s.cc[i] ?? 0))} width={dayW(x)} height={Math.max(0, y(0) - y(Math.max(0, s.cc[i] ?? 0)))} fill="var(--c-teal)" opacity={0.6} />
            ))}
          </g>
        );
      },
    },
    quakeLane(t, quakes, quakesError, dayW, missing, errText),
    tiltLane(t, tilt, tiltError, tiltStation, missing, errText),
  ];
  return (
    <TimeLanes t0={t0} t1={t1} lanes={fitLanes(lanes, height)} />
  );
}

type Missing = (msg: string) => Lane["draw"];

function quakeLane(t: ReturnType<typeof useFT>, q: Seismicity | undefined, error: unknown, dayW: (x: (v: number) => number) => number, missing: Missing, errText: (e: unknown) => string): Lane {
  const label = (
    <span className="flex flex-col gap-0.5">
      <span className="font-medium text-fg">{t("seismicity")}</span>
      <span>{t("perDay")}</span>
    </span>
  );
  if (error || !q) return { id: "quakes", label, height: 44, aria: t("seismicity"), draw: missing(error ? t("sourceFailed", { error: errText(error) }) : t("loading")) };
  const bins = q.bins.map(sec);
  const types = q.types.length ? q.types : Object.keys(q.counts);
  const totals = bins.map((_, i) => types.reduce((a, ty) => a + (q.counts[ty]?.[i] ?? 0), 0));
  const total = totals.reduce((a, b) => a + b, 0);
  return {
    id: "quakes",
    label,
    height: 96,
    aria: t("quakesAria", { n: total, days: bins.length, max: Math.max(0, ...totals) }),
    draw: (x, w, h) => {
      const { y, ticks } = yScale([...totals, 0], h, { pad: 8, zero: true });
      return (
        <g>
          <YTicks ticks={ticks} y={y} w={w} />
          {bins.map((b, i) => {
            let base = 0;
            return types.map((ty, k) => {
              const v = q.counts[ty]?.[i] ?? 0;
              const r = v ? <rect key={`${i}-${ty}`} x={x(b) + 0.5} y={y(base + v)} width={dayW(x)} height={Math.max(0, y(base) - y(base + v))} fill={QUAKE_COLORS[k % QUAKE_COLORS.length]} /> : null;
              base += v;
              return r;
            });
          })}
          <g>
            {types.slice(0, 5).map((ty, k) => (
              <text key={ty} x={w - 4 - (types.slice(0, 5).length - 1 - k) * 56} y={12} fontSize={12} textAnchor="end" fill={QUAKE_COLORS[k % QUAKE_COLORS.length]}>
                {ty}
              </text>
            ))}
          </g>
        </g>
      );
    },
  };
}

function tiltLane(t: ReturnType<typeof useFT>, s: TiltSeries | undefined, error: unknown, station: string | null, missing: Missing, errText: (e: unknown) => string): Lane {
  const label = (
    <span className="flex flex-col gap-0.5">
      <span className="font-medium text-fg">{t("tiltRadial")}</span>
      <span>{station ? `${station} · µrad` : "µrad"}</span>
    </span>
  );
  if (error) return { id: "tilt", label, height: 44, aria: t("tiltRadial"), draw: missing(t("sourceFailed", { error: errText(error) })) };
  if (!station) return { id: "tilt", label, height: 44, aria: t("tiltRadial"), draw: missing(t("noTilt")) };
  if (!s) return { id: "tilt", label, height: 44, aria: t("tiltRadial"), draw: missing(t("loading")) };
  const ts = s.t.map(sec);
  return {
    id: "tilt",
    label,
    height: 96,
    aria: t("tiltAria", { station, rate: num(s.radial_rate, 2) }),
    draw: (x, w, h) => {
      const { y, ticks } = yScale(s.radial, h, { pad: 8 });
      return (
        <g>
          <YTicks ticks={ticks} y={y} w={w} />
          <path d={linePath(ts, s.radial, x, y)} fill="none" stroke="var(--c-warn)" strokeWidth={1.75} />
        </g>
      );
    },
  };
}

function PairList({ pairs, lookback, selected, onSelect }: { pairs: Pair[]; lookback: number; selected: string | null; onSelect: (p: string) => void }) {
  const t = useFT();
  if (pairs.length === 0) return <p className="text-sm text-fg-muted">{t("noPairs")}</p>;
  return (
    <ul className="flex flex-col gap-1.5" aria-label={t("pairsLabel", { n: pairs.length })}>
      {pairs.map((p) => {
        const cov = Math.max(0, Math.min(1, p.days / Math.max(lookback, 1)));
        return (
          <li key={p.pair} className={clsx("rounded-md border px-2 py-1.5", selected === p.pair ? "border-accent bg-accent-soft" : "border-line")}>
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <button type="button" aria-pressed={selected === p.pair} onClick={() => onSelect(p.pair)} className="font-mono text-sm text-fg hover:underline">
                {p.pair}
              </button>
              <span className="text-fg-muted">{t(p.kind === "auto" ? "pairAuto" : "pairCross")}</span>
              <span className="ms-auto tabular-nums text-fg">{p.latest ? `${num(p.latest.dvv, 3)} % · cc ${num(p.latest.cc, 2)}` : "—"}</span>
            </div>
            <div className="mt-1 flex items-center gap-2 text-xs text-fg-muted">
              <svg width={80} height={8} role="img" aria-label={t("coverageAria", { days: p.days, lookback })} className="shrink-0">
                <rect width={80} height={8} rx={2} fill="var(--c-surface-2)" />
                <rect width={Math.max(1, cov * 80)} height={8} rx={2} fill="var(--c-teal)" />
              </svg>
              <span>{t("pairDays", { n: p.days, last: dayText(p.last_day) })}</span>
            </div>
          </li>
        );
      })}
    </ul>
  );
}

function Recompute({ volcano }: { volcano: Volcano }) {
  const t = useFT();
  const notify = useNotify();
  const perms = useFcPermissions();
  const rc = useRecompute();
  const [open, setOpen] = useState(false);
  const [from, setFrom] = useState(() => isoDay(Date.now() - volcano.noise.lookback_days * DAY));
  if (!perms.can(NOISE)) return null;
  return (
    <>
      <Button size="sm" onClick={() => setOpen(true)}>
        <RefreshCcw aria-hidden className="size-4" />
        {t("recompute")}
      </Button>
      <ConfirmDialog
        open={open}
        tone="primary"
        title={t("recomputeTitle", { volcano: volcano.display_name })}
        description={t("recomputeBody")}
        confirmLabel={t("recompute")}
        busy={rc.isPending}
        error={rc.error}
        confirmDisabledReason={!from || from > isoDay(Date.now()) ? t("recomputeFromBad") : undefined}
        onCancel={() => {
          setOpen(false);
          rc.reset();
        }}
        onConfirm={() =>
          rc.mutate(
            { volcano: volcano.id, from },
            {
              onSuccess: (r) => {
                notify({ type: "success", header: t("recomputeRequested", { from: dayText(r.from) }) });
                setOpen(false);
              },
            },
          )
        }
      >
        <Field label={t("recomputeFrom")}>
          <Input type="date" value={from} max={isoDay(Date.now())} onChange={(e) => setFrom(e.target.value)} />
        </Field>
      </ConfirmDialog>
    </>
  );
}
