/** A station's noise: per seismic channel its PPSD against the noise models, noise by time of day, and band levels. */
import { useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { formatDateTime, formatNumber, useT } from "@openkaldera/app-sdk";
import { useNoiseOverview, useNoisePpsd, usePublicSettings, type NoiseBand, type NoisePpsd } from "@openkaldera/sdk";
import { Container, EmptyState, ErrorState, Loading, Select, StatTile } from "@openkaldera/ui";
import { bandLabel, noiseMessages } from "./messages";
import { localZone, noiseState } from "./model";
import { channelOf } from "./plot";
import { PpsdChart } from "./PpsdChart";
import { TimeOfDayChart, type TodMode } from "./TimeOfDayChart";

const BAND_COLORS = ["var(--c-accent)", "var(--c-warn)", "var(--c-info)", "var(--c-ok)"];

export function StationNoise({ station }: { station: string }) {
  const t = useT(noiseMessages);
  const overview = useNoiseOverview(24);
  const [params, setParams] = useSearchParams();
  const [days, setDays] = useState(7);
  const channels = useMemo(() => (overview.data?.channels ?? []).filter((c) => channelOf(c.sid).station === station).sort((a, b) => channelOf(a.sid).channel.localeCompare(channelOf(b.sid).channel)), [overview.data, station]);
  const asked = params.get("sid");
  const sel = channels.find((c) => c.sid === asked) ?? channels.find((c) => c.sid.endsWith("_Z") && c.response !== "none") ?? channels[0] ?? null;
  const select = (sid: string) =>
    setParams(
      (p) => {
        p.set("sid", sid);
        return p;
      },
      { replace: true },
    );
  const ppsd = useNoisePpsd(sel && sel.response !== "none" ? sel.sid : null, days);

  if (overview.isPending) return <Loading label={t("loading")} />;
  if (overview.isError) return <ErrorState error={overview.error} onRetry={() => void overview.refetch()} />;
  if (!sel) return <EmptyState title={t("stationNone")} description={t("stationNoneHint")} />;

  return (
    <div className="flex flex-col gap-[var(--d-gap)]">
      <div className="flex flex-wrap items-center gap-2">
        <div role="group" aria-label={t("channelPicker")} className="flex flex-wrap gap-1">
          {channels.map((c) => {
            const s = noiseState(c);
            return (
              <button
                key={c.sid}
                type="button"
                aria-pressed={c.sid === sel.sid}
                onClick={() => select(c.sid)}
                className={`inline-flex h-8 items-center gap-1.5 rounded-md border px-2.5 font-mono text-sm ${c.sid === sel.sid ? "border-accent bg-accent-soft text-fg" : "border-line text-fg-muted hover:text-fg"}`}
              >
                <span aria-hidden className={`inline-block size-2 rounded-full ${s === "dead" ? "bg-bad" : s === "noisy" ? "bg-warn" : s === "ok" ? "bg-ok" : "bg-fg-muted"}`} />
                {channelOf(c.sid).channel}
                <span className="sr-only">{t(`state_${s}`)}</span>
              </button>
            );
          })}
        </div>
        <label className="ml-auto flex items-center gap-2 text-sm text-fg-muted">
          {t("period")}
          <Select width="auto" value={String(days)} onChange={(e) => setDays(Number(e.target.value))} options={[1, 7, 30, 90].map((d) => ({ value: String(d), label: t("daysOption", { d }) }))} />
        </label>
      </div>
      {sel.response === "none" ? (
        <EmptyState
          title={t("noResponseChannel", { code: channelOf(sel.sid).code })}
          description={t("noResponseChannelHint")}
          action={<Link to="/stations/inventory" className="text-sm font-medium text-link hover:underline">{t("openInventory")}</Link>}
        />
      ) : ppsd.isPending ? (
        <Loading label={t("loading")} />
      ) : ppsd.isError ? (
        <ErrorState error={ppsd.error} onRetry={() => void ppsd.refetch()} />
      ) : (
        <ChannelNoise data={ppsd.data} days={days} flags={sel.flags} />
      )}
    </div>
  );
}

function ChannelNoise({ data, days, flags }: { data: NoisePpsd; days: number; flags: { kind: string; severity: string; detail: string }[] }) {
  const t = useT(noiseMessages);
  const [mode, setMode] = useState<TodMode>("relative");
  const settings = usePublicSettings();
  const local = localZone(settings.data?.defaults.time_zone ?? "");
  const [zone, setZone] = useState<"utc" | "local">("local");
  const s = data.summary;
  const pct = (v: number | null) => (v === null ? "–" : `${formatNumber(v, { maximumFractionDigits: 0 })}%`);
  const db = (v: number | null) => (v === null ? "–" : t("dbValue", { v: formatNumber(v, { maximumFractionDigits: 1, signDisplay: "exceptZero" }) }));
  const status = data.status;
  return (
    <>
      {s.segments === 0 && (
        <p className="rounded-md border border-line bg-surface-2 px-[min(0.75rem,var(--d-pad))] py-2 text-sm text-fg-muted">
          {data.live ? t("waitingLive", { windows: data.live.windows, from: formatDateTime(data.live.from, { timeStyle: "short", timeZone: "UTC" }) }) : t("waiting")}
        </p>
      )}
      {flags.length > 0 && (
        <ul className="flex flex-col gap-1">
          {flags.map((f) => (
            <li key={f.kind} className={`rounded-md px-[min(0.75rem,var(--d-pad))] py-1.5 text-sm ${f.severity === "fault" ? "bg-bad-soft text-bad" : "bg-warn-soft text-warn"}`}>
              <span className="font-medium">{t(f.kind === "psd-dead" ? "flagDead" : "flagNoisy")}</span> · {f.detail}
            </li>
          ))}
        </ul>
      )}
      <div className="grid gap-[var(--d-gap)] xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <Container title={t("ppsdTitle", { code: channelOf(data.sid).code })} description={t("ppsdSubtitle", { segments: s.segments, days, response: t(`response_${status?.response === "sensitivity" ? "sensitivity" : "full"}`) })}>
          <PpsdChart data={data} height={420} />
        </Container>
        <div className="flex flex-col gap-[var(--d-gap)]">
          <div className="grid grid-cols-2 gap-[var(--d-gap-s)]">
            <StatTile label={t("tileDistance")} value={db(s.nlnm_distance_db)} hint={t("tileDistanceHint")} />
            <StatTile label={t("tileBelow")} value={pct(s.below_nlnm_pct)} tone={s.below_nlnm_pct !== null && s.below_nlnm_pct > 0 ? "warn" : undefined} hint={t("tileBelowHint")} />
            <StatTile label={t("tileAbove")} value={pct(s.above_nhnm_pct)} tone={s.above_nhnm_pct !== null && s.above_nhnm_pct > 0 ? "warn" : undefined} hint={t("tileAboveHint")} />
            <StatTile label={t("tileSegments")} value={s.segments} hint={t("tileSegmentsHint")} />
          </div>
          <Container title={t("bandsTitle")} description={t("bandsSubtitle")}>
            <BandBars bands={data.bands} levels={s.bands} />
          </Container>
        </div>
      </div>
      <div className="grid gap-[var(--d-gap)] xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <Container
          title={t("todTitle")}
          description={t("todSubtitle")}
          actions={
            <div className="flex flex-wrap gap-2">
              <Select aria-label={t("todModeLabel")} width="auto" value={mode} onChange={(e) => setMode(e.target.value as TodMode)} options={[{ value: "relative", label: t("todRelative") }, { value: "absolute", label: t("todAbsolute") }]} />
              <Select aria-label={t("zoneLabel")} width="auto" value={zone} onChange={(e) => setZone(e.target.value as "utc" | "local")} options={[{ value: "local", label: t("zoneLocal", { zone: local.name }) }, { value: "utc", label: "UTC" }]} />
            </div>
          }
        >
          <TimeOfDayChart data={data} height={300} mode={mode} shift={zone === "utc" ? 0 : local.shift} zone={zone === "utc" ? "UTC" : local.name} />
        </Container>
        <Container title={t("seriesTitle")} description={t("seriesSubtitle")}>
          <BandSeries data={data} />
        </Container>
      </div>
    </>
  );
}

/** Each band's level as a bar on a shared dB scale, with the value. */
function BandBars({ bands, levels }: { bands: NoiseBand[]; levels: { name: string; db: number | null }[] }) {
  const t = useT(noiseMessages);
  const vals = levels.map((l) => l.db).filter((v): v is number => v !== null);
  const lo = Math.floor((Math.min(...vals, -160) - 5) / 10) * 10;
  const hi = Math.ceil((Math.max(...vals, -100) + 5) / 10) * 10;
  return (
    <ul className="flex flex-col gap-2">
      {bands.map((b, i) => {
        const v = levels.find((l) => l.name === b.name)?.db ?? null;
        return (
          <li key={b.name} className="grid grid-cols-[minmax(0,11rem)_minmax(0,1fr)_4.5rem] items-center gap-2 text-sm">
            <span className="truncate text-fg" title={bandLabel(t, b.name)}>
              {bandLabel(t, b.name)}
              <span className="block text-xs text-fg-muted">{t("bandRange", { lo: b.min_period_s, hi: b.max_period_s })}</span>
            </span>
            <span className="h-2.5 rounded-sm bg-surface-2">
              {v !== null && <span className="block h-full rounded-sm" style={{ width: `${Math.max(2, ((v - lo) / (hi - lo)) * 100)}%`, background: BAND_COLORS[i % BAND_COLORS.length] }} />}
            </span>
            <span className="text-right tabular-nums text-fg">{v === null ? "–" : t("dbValue", { v: formatNumber(v, { maximumFractionDigits: 0 }) })}</span>
          </li>
        );
      })}
    </ul>
  );
}

/** Each band's level per hour segment over the period: day and night cultural noise, storms in the microseisms. */
function BandSeries({ data }: { data: NoisePpsd }) {
  const t = useT(noiseMessages);
  const W = 520;
  const H = 260;
  const pts = data.band_series;
  if (pts.length < 2) return <p className="py-10 text-center text-sm text-fg-muted">{t("seriesEmpty")}</p>;
  const t0 = Date.parse(pts[0]!.start);
  const t1 = Date.parse(pts[pts.length - 1]!.start) || t0 + 1;
  const vals = pts.flatMap((p) => p.db).filter((v): v is number => v !== null);
  const lo = Math.floor((Math.min(...vals) - 3) / 10) * 10;
  const hi = Math.ceil((Math.max(...vals) + 3) / 10) * 10;
  const L = 40;
  const x = (ms: number) => L + ((ms - t0) / Math.max(1, t1 - t0)) * (W - L - 8);
  const y = (v: number) => 6 + ((hi - v) / (hi - lo || 1)) * (H - 30);
  const ticks: number[] = [];
  for (let v = lo; v <= hi; v += 10) ticks.push(v);
  return (
    <div>
      <svg role="img" aria-label={t("seriesLabel", { n: pts.length })} viewBox={`0 0 ${W} ${H}`} className="block h-auto w-full">
        {ticks.map((v) => (
          <g key={v}>
            <line x1={L} x2={W - 8} y1={y(v)} y2={y(v)} stroke="var(--c-line)" strokeOpacity={0.6} />
            <text x={L - 4} y={y(v) + 4} textAnchor="end" fontSize={12} fill="var(--c-fg-muted)">{v}</text>
          </g>
        ))}
        {data.bands.map((b, i) => {
          let d = "";
          let pen = false;
          for (const p of pts) {
            const v = p.db[i];
            if (v === null || v === undefined) {
              pen = false;
              continue;
            }
            d += `${pen ? "L" : "M"}${x(Date.parse(p.start)).toFixed(1)},${y(v).toFixed(1)}`;
            pen = true;
          }
          return <path key={b.name} d={d} fill="none" stroke={BAND_COLORS[i % BAND_COLORS.length]} strokeWidth={1.5} strokeLinejoin="round" />;
        })}
        <text x={L} y={H - 6} fontSize={12} fill="var(--c-fg-muted)">{formatDateTime(t0, { dateStyle: "medium", timeZone: "UTC" })}</text>
        <text x={W - 8} y={H - 6} textAnchor="end" fontSize={12} fill="var(--c-fg-muted)">{formatDateTime(t1, { dateStyle: "medium", timeZone: "UTC" })}</text>
      </svg>
      <div className="mt-1 flex flex-wrap gap-x-[var(--d-gap)] gap-y-1 text-xs text-fg-muted">
        {data.bands.map((b, i) => (
          <span key={b.name} className="inline-flex items-center gap-1.5">
            <span aria-hidden className="inline-block h-0.5 w-4" style={{ background: BAND_COLORS[i % BAND_COLORS.length] }} />
            {bandLabel(t, b.name)}
          </span>
        ))}
      </div>
    </div>
  );
}
