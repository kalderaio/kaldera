import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import { AudioWaveform, Pause, Play, Plus } from "lucide-react";
import { formatNumber, formatSeconds, useT } from "@openkaldera/app-sdk";
import {
  ChannelBuffer,
  StripDecimator,
  decodeSelection,
  encodeSelection,
  onlineStreams,
  openLive,
  resumeBackfill,
  shortLabel,
  sortSelection,
  toChannel,
  useHealth,
  useStationSites,
  useStreams,
  LIVE_MAX_STREAMS,
  type Channel,
  type LiveStatus,
  type SavedView,
  type SortOrder,
} from "@openkaldera/sdk";
import { Badge, Button, Card, EmptyState, ErrorState, Field, FigureButton, IconButton, inputClass, Loading, LiveStrip, PageHeader, SegmentedControl, type LiveStripHandle } from "@openkaldera/ui";
import { AnalyseDrawer } from "./AnalyseDrawer";
import { ChannelDrawer } from "./ChannelDrawer";
import { liveMessages } from "./messages";
import { SelectionChips } from "./SelectionChips";

const WINDOWS = [
  { minutes: 1, label: "window1" },
  { minutes: 5, label: "window5" },
  { minutes: 10, label: "window10" },
] as const;
const STALE_MS = 30_000;
const SUMMARY_SECONDS = 10;
const DEFAULT_CHANNELS = 3;
/** Above this many channels the view starts compact. */
const COMPACT_ABOVE = 8;

type Density = "comfortable" | "compact";

declare global {
  // Opt-in draw profiling for performance checks: set window.__kalLiveProfile = [] and read durations (ms).
  var __kalLiveProfile: number[] | undefined;
}

export function LivePage() {
  const t = useT(liveMessages);
  const streams = useStreams();
  // Log channels carry text, not samples; everything else can be drawn.
  const channels = useMemo(() => (streams.data ?? []).filter((s) => s.kind === "waveform" || s.kind === "scalar").map(toChannel), [streams.data]);

  if (streams.isPending) return <Loading label={t("loadingStreams")} />;
  if (streams.isError) return <ErrorState error={streams.error} onRetry={() => streams.refetch()} />;
  if (channels.length === 0) {
    return (
      <>
        <PageHeader title={t("title")} description={t("description")} />
        <EmptyState headingLevel={2} title={t("noStreams")} description={t("noStreamsBody")} />
      </>
    );
  }
  return <LiveView channels={channels} />;
}

/** The selection lives in the URL (?ch=NET.STA.LOC.CHA,…&window=5), so a view is shared by its link. */
function useSelection(channels: Channel[]) {
  const [params, setParams] = useSearchParams();
  const decoded = useMemo(() => decodeSelection(params, channels), [params, channels]);
  const sids = decoded.explicit
    ? decoded.sids.slice(0, LIVE_MAX_STREAMS)
    : channels.filter((c) => c.channel === "HHZ").slice(0, DEFAULT_CHANNELS).map((c) => c.sid);
  const minutes = WINDOWS.find((w) => String(w.minutes) === params.get("window"))?.minutes ?? 5;
  const update = useCallback(
    (next: { sids?: string[]; minutes?: number }) => {
      let p = new URLSearchParams(params);
      if (next.sids) p = encodeSelection(p, next.sids, channels);
      if (next.minutes) p.set("window", String(next.minutes));
      setParams(p, { replace: true });
    },
    [params, setParams, channels],
  );
  return { sids, minutes, update };
}

function LiveView({ channels }: { channels: Channel[] }) {
  const t = useT(liveMessages);
  const { sids: selected, minutes, update } = useSelection(channels);
  const sites = useStationSites();
  const health = useHealth();
  const online = useMemo(() => (health.isSuccess ? onlineStreams(health.data) : null), [health.isSuccess, health.data]);
  const byCode = useMemo(() => new Map(channels.map((c) => [c.sid, c])), [channels]);

  const [order, setOrder] = useState<SortOrder>("selected");
  const [densityChoice, setDensityChoice] = useState<Density | null>(null);
  const density: Density = densityChoice ?? (selected.length > COMPACT_ABOVE ? "compact" : "comfortable");
  const sids = useMemo(() => sortSelection(selected, byCode, order), [selected, byCode, order]);
  const windowSeconds = minutes * 60;
  const sidsKey = [...selected].sort().join(",");
  const [paused, setPaused] = useState(false);
  const [status, setStatus] = useState<LiveStatus>({ state: "connecting" });
  const [lost, setLost] = useState<number | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [analysing, setAnalysing] = useState<string | null>(null);
  const addButton = useRef<HTMLButtonElement>(null);

  // Samples live outside React: one ring buffer per channel, and one drawing handle per strip.
  const buffers = useRef(new Map<string, ChannelBuffer>());
  const handles = useRef(new Map<string, LiveStripHandle>());
  const bufferWindow = useRef(windowSeconds);
  // One incremental decimator per buffer: a new buffer (window or rate change) starts a new one.
  const decimators = useRef(new WeakMap<ChannelBuffer, StripDecimator>());

  // The connection: one fetch for all selected channels, reopened when the set (not its order) or window changes.
  useEffect(() => {
    if (selected.length === 0) return;
    const set = [...selected];
    const map = buffers.current;
    if (bufferWindow.current !== windowSeconds) {
      map.clear();
      bufferWindow.current = windowSeconds;
    }
    for (const sid of [...map.keys()]) if (!set.includes(sid)) map.delete(sid);
    const ac = new AbortController();
    void openLive({
      sids: set,
      initialBackfill: windowSeconds,
      resumeBackfill: () => {
        // The oldest "last sample" among the channels, so every channel's gap is filled.
        let oldest: number | null = null;
        for (const sid of set) {
          const end = map.get(sid)?.end ?? null;
          if (end === null) return windowSeconds;
          oldest = oldest === null ? end : Math.min(oldest, end);
        }
        return resumeBackfill(oldest, Date.now() / 1000, windowSeconds);
      },
      onRecord: (r) => {
        let b = map.get(r.sid);
        if (!b || b.rate !== r.sample_rate) {
          b = new ChannelBuffer(r.sample_rate, windowSeconds);
          map.set(r.sid, b);
        }
        b.append(Date.parse(r.start) / 1000, r.samples);
      },
      onLost: (packets) => {
        for (const b of map.values()) b.markGap();
        setLost((n) => (n ?? 0) + packets);
      },
      onStatus: setStatus,
      signal: ac.signal,
    });
    return () => ac.abort();
    // sidsKey stands for the selected set; attempt reopens after an error.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sidsKey, windowSeconds, attempt]);

  // Drawing: at most once per animation frame (once a second when the user prefers reduced motion), never per
  // record, and only for strips in or near the viewport. Paused stops drawing; buffering continues.
  useEffect(() => {
    if (paused || selected.length === 0) return;
    const draw = () => {
      const t0 = performance.now();
      const end = Date.now() / 1000;
      const start = end - windowSeconds;
      for (const [sid, b] of buffers.current) {
        b.trimBefore(start - 1);
        const h = handles.current.get(sid);
        if (!h || !h.visible()) continue;
        let d = decimators.current.get(b);
        if (!d) {
          d = new StripDecimator();
          decimators.current.set(b, d);
        }
        h.draw(d.update(b, start, end, h.columns()), start, end);
      }
      globalThis.__kalLiveProfile?.push(performance.now() - t0);
    };
    const reduce = typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduce) {
      draw();
      const timer = setInterval(draw, 1000);
      return () => clearInterval(timer);
    }
    let raf = requestAnimationFrame(function loop() {
      draw();
      raf = requestAnimationFrame(loop);
    });
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paused, sidsKey, windowSeconds]);

  // Latency, staleness, peaks and the text alternative change slowly: refresh them once a second.
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const onHandle = useMemo(() => {
    const m = new Map<string, (h: LiveStripHandle | null) => void>();
    for (const sid of selected) m.set(sid, (h) => (h ? handles.current.set(sid, h) : handles.current.delete(sid)));
    return m;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sidsKey]);

  const codes = useMemo(() => selected.map((s) => byCode.get(s)?.code).filter((c): c is string => !!c), [selected, byCode]);
  const loadView = (v: SavedView) => {
    const known = new Map(channels.map((c) => [c.code, c.sid]));
    update({ sids: v.codes.map((c) => known.get(c)).filter((s): s is string => !!s).slice(0, LIVE_MAX_STREAMS), minutes: v.minutes });
  };

  return (
    <>
      <PageHeader
        title={t("title")}
        description={t("description")}
        actions={
          <Button onClick={() => setPaused((p) => !p)} aria-pressed={paused} aria-describedby="live-pause-help" disabled={selected.length === 0}>
            {paused ? <Play aria-hidden className="size-4" /> : <Pause aria-hidden className="size-4" />}
            {paused ? t("resume") : t("pause")}
          </Button>
        }
      />
      <p id="live-pause-help" className="sr-only">
        {t("pauseHelp")}
      </p>

      <Card className="mb-[var(--d-gap)] flex flex-col gap-[var(--d-gap-s)] p-[min(1rem,var(--d-pad))]">
        <SelectionChips
          sids={sids}
          byCode={byCode}
          onRemove={(sid) => update({ sids: selected.filter((s) => s !== sid) })}
          after={
            <Button ref={addButton} size="sm" variant="primary" aria-haspopup="dialog" aria-expanded={drawerOpen} onClick={() => setDrawerOpen((o) => !o)}>
              <Plus aria-hidden className="size-4" />
              {t("addChannels")}
            </Button>
          }
        />
        <div className="flex flex-wrap items-end gap-[var(--d-gap)]">
          <Field label={t("window")}>
            <select className={inputClass} value={minutes} onChange={(e) => update({ minutes: Number(e.target.value) })}>
              {WINDOWS.map((w) => (
                <option key={w.minutes} value={w.minutes}>
                  {t(w.label)}
                </option>
              ))}
            </select>
          </Field>
          <Field label={t("sort")}>
            <select className={inputClass} value={order} onChange={(e) => setOrder(e.target.value as SortOrder)}>
              <option value="selected">{t("sortSelected")}</option>
              <option value="station">{t("sortStation")}</option>
            </select>
          </Field>
          <div className="flex flex-col gap-1.5">
            <span id="live-density" className="text-sm font-medium text-fg">
              {t("density")}
            </span>
            <SegmentedControl
              labelledBy="live-density"
              value={density}
              onChange={setDensityChoice}
              options={[
                { value: "comfortable", label: t("comfortable") },
                { value: "compact", label: t("compact") },
              ]}
            />
          </div>
        </div>
      </Card>

      <StatusLine status={status} paused={paused} now={now} onRetry={() => setAttempt((n) => n + 1)} />
      {lost !== null && (
        <div role="status" className="mb-[var(--d-gap)] flex items-center justify-between gap-[var(--d-gap-s)] rounded-lg border border-line bg-surface-2 px-[min(1rem,var(--d-pad))] py-2 text-sm text-fg-muted">
          <span>{t("lost", { count: lost })}</span>
          <Button size="sm" variant="ghost" onClick={() => setLost(null)}>
            {t("dismiss")}
          </Button>
        </div>
      )}

      {selected.length === 0 ? (
        <EmptyState headingLevel={2} title={t("noneSelected")} description={t("noneSelectedBody")} />
      ) : (
        <Card className={density === "compact" ? "px-[min(1rem,var(--d-pad))] py-2" : "p-[min(1rem,var(--d-pad))]"}>
          <div data-figure-actions className="flex justify-end">
            <FigureButton title={t("title")} />
          </div>
          <ul className={density === "compact" ? "flex flex-col" : "flex flex-col gap-[var(--d-gap-s)]"}>
            {sids.map((sid, i) => (
              <ChannelStrip
                key={sid}
                channel={byCode.get(sid)}
                sid={sid}
                buffer={buffers.current.get(sid)}
                now={now}
                last={i === sids.length - 1}
                density={density}
                onHandle={onHandle.get(sid)!}
                onAnalyse={() => setAnalysing(sid)}
              />
            ))}
          </ul>
        </Card>
      )}

      <AnalyseDrawer sid={analysing} channels={channels} minutes={minutes} timeZone={browserZone} onClose={() => setAnalysing(null)} />

      <ChannelDrawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        returnFocus={addButton}
        channels={channels}
        sites={sites.data ?? new Map()}
        online={online}
        selected={selected}
        onChange={(next) => update({ sids: next })}
        minutes={minutes}
        codes={codes}
        onLoadView={loadView}
      />
    </>
  );
}

/**
 * Connection state in a polite live region. Its text changes only when the state changes, so a screen reader
 * hears "reconnecting in 8 s" once; the countdown next to it is visual only.
 */
function StatusLine({ status, paused, now, onRetry }: { status: LiveStatus; paused: boolean; now: number; onRetry: () => void }) {
  const t = useT(liveMessages);
  const announced = useMemo(() => {
    if (paused) return t("statusPaused");
    switch (status.state) {
      case "connecting":
        return t("statusConnecting");
      case "live":
        return t("statusLive");
      case "reconnecting":
        return t("statusReconnecting", { seconds: Math.max(1, Math.ceil((status.retryAt - Date.now()) / 1000)) });
      case "error":
        if (status.status === 401) return t("statusSignedOut");
        if (status.status === 403) return status.message ? t("statusDenied", { message: status.message }) : t("statusDeniedPlain");
        return t("statusRejected", { message: status.message || String(status.status) });
    }
  }, [status, paused, t]);
  const tone = status.state === "error" ? "text-bad" : status.state === "live" && !paused ? "text-ok" : "text-fg-muted";
  const countdown = status.state === "reconnecting" ? Math.max(0, Math.ceil((status.retryAt - Math.max(now, Date.now())) / 1000)) : null;
  return (
    <div className="mb-[var(--d-gap)] flex flex-wrap items-center gap-[var(--d-gap-s)] text-sm">
      <span className={`inline-flex items-center gap-2 ${tone}`}>
        <span aria-hidden className={`size-2 rounded-full bg-current ${status.state === "live" && !paused ? "motion-safe:animate-pulse" : ""}`} />
        <span role="status" aria-live="polite">
          {announced}
        </span>
      </span>
      {countdown !== null && !paused && (
        <span aria-hidden className="text-xs text-fg-muted">
          {countdown > 0 ? formatSeconds(countdown) : t("statusReconnectingNow")}
        </span>
      )}
      {status.state === "error" && status.status !== 401 && (
        <Button size="sm" onClick={onRetry}>
          {t("tryAgain")}
        </Button>
      )}
    </div>
  );
}

const browserZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

const compactNumber = () => new Intl.NumberFormat(document.documentElement.lang === "id" ? "id-ID" : "en-US", { notation: "compact", maximumFractionDigits: 1 });

function ChannelStrip({
  channel,
  sid,
  buffer,
  now,
  last,
  density,
  onHandle,
  onAnalyse,
}: {
  onAnalyse: () => void;
  channel: Channel | undefined;
  sid: string;
  buffer: ChannelBuffer | undefined;
  now: number;
  last: boolean;
  density: Density;
  onHandle: (h: LiveStripHandle | null) => void;
}) {
  const t = useT(liveMessages);
  const id = `live-${sid.replace(/[^A-Za-z0-9_-]/g, "_")}`;
  const end = buffer?.end ?? null;
  const latency = end === null ? null : Math.max(0, now / 1000 - end);
  const silentMs = buffer?.lastArrival != null ? now - buffer.lastArrival : null;
  const stale = silentMs !== null && silentMs > STALE_MS;
  const stats = buffer?.stats(now / 1000 - SUMMARY_SECONDS) ?? null;
  const fmt = (v: number) => formatNumber(v, { maximumFractionDigits: 1 });
  const latencyText = latency === null ? t("noData") : t("behind", { time: formatSeconds(Math.round(latency)) });
  const staleBadge = stale && (
    <span title={t("staleHint", { time: formatSeconds(Math.round((silentMs ?? 0) / 1000)) })}>
      <Badge tone="warn">{t("stale")}</Badge>
    </span>
  );
  const summary = (
    <p id={`${id}-summary`} className="sr-only">
      {stats ? t("summary", { min: fmt(stats.min), max: fmt(stats.max), mean: fmt(stats.mean) }) : t("summaryEmpty")}
    </p>
  );

  if (density === "compact") {
    const peak = stats ? Math.max(Math.abs(stats.min), Math.abs(stats.max)) : null;
    return (
      <li className="grid grid-cols-[13rem_1fr] items-start gap-[var(--d-gap-s)] border-b border-line/50 last:border-0">
        <div className="flex min-w-0 flex-col justify-center py-1" style={{ minHeight: 40 }}>
          <span className="truncate font-mono text-xs font-medium text-fg" title={sid}>
            {channel ? shortLabel(channel) : sid}
          </span>
          <span className="flex flex-wrap items-center gap-x-2 text-xs tabular-nums text-fg-muted">
            <span>{latencyText}</span>
            {peak !== null && <span>{t("peak", { value: compactNumber().format(peak) })}</span>}
            {staleBadge}
            <IconButton label={t("analyseChannel", { sid })} icon={AudioWaveform} size="sm" onClick={onAnalyse} />
          </span>
        </div>
        <div>
          <LiveStrip label={t("stripLabel", { sid })} describedBy={`${id}-summary`} height={40} compact showTimeAxis={last} onHandle={onHandle} />
          {summary}
        </div>
      </li>
    );
  }
  return (
    <li>
      <div className="mb-1 flex flex-wrap items-center gap-[var(--d-gap-s)]">
        <span className="font-mono text-sm font-medium text-fg">{sid}</span>
        {buffer && <span className="text-xs text-fg-muted">{t("rate", { rate: buffer.rate })}</span>}
        <span className="text-xs tabular-nums text-fg-muted">{latencyText}</span>
        {staleBadge}
        <Button size="sm" variant="ghost" className="ms-auto" onClick={onAnalyse} aria-label={t("analyseChannel", { sid })}>
          <AudioWaveform aria-hidden className="size-4" />
          {t("analyse")}
        </Button>
      </div>
      <LiveStrip label={t("stripLabel", { sid })} describedBy={`${id}-summary`} showTimeAxis={last} onHandle={onHandle} />
      {summary}
    </li>
  );
}
