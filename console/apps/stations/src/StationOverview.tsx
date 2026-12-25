import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { formatBytes, formatDateTime, formatNumber, useT } from "@openkaldera/app-sdk";
import { parseSid, useGaps, useQc, useQcMinutes, useSohHistory } from "@openkaldera/sdk";
import { LocationPanel, placePath, useNetwork } from "@openkaldera/registry";
import { ageSeconds, ageText, Button, conditionLabel, Container, type Freshness, Loading, MassPositionBars, shortDuration, Sparkline, StatTile, StatusBadge, StatusGlyph, Timeline, type Tone, Verdict } from "@openkaldera/ui";
import { stationsMessages } from "./messages";
import { SegmentFiles } from "./SegmentFiles";
import { batteryState, dataState, downsample, massComponents, massState, segments, type Sample, type StationView } from "./model";
import { SeverityBadge, flagKind } from "./flags";
import { LEGEND } from "./text";

/** The station's summary: the verdict, its key figures, channels and quality at a glance, and where it is. */
export function StationSummary({ view: x, now, onOpen }: { view: StationView; now: number; onOpen: (tab: "health" | "data") => void }) {
  const t = useT(stationsMessages);
  const headline = x.state === "ok" ? t("detailVerdictOk", { station: x.code }) : x.state === "stopped" ? t("detailVerdictStopped", { station: x.code }) : x.state === "late" ? t("detailVerdictLate", { station: x.code }) : t("detailVerdictUnknown", { station: x.code });
  const detail = [x.link ? t("linkIncident", { link: x.link.root.id, reason: x.link.reason }) : null, x.gps ? (x.gps.locked ? t("gpsLocked") : t("gpsUnlocked", { time: shortDuration(ageSeconds(x.gps.since, now) ?? 0) })) : null, ...x.sohFlags.filter((f) => f.severity !== "info").map((f) => flagKind(t, f.kind))].filter(Boolean).join(" · ");
  const streaming = x.streams.filter((s) => dataState(s, now) === "ok").length;
  const open = [...x.flags, ...x.sohFlags].filter((f) => f.severity !== "info");
  const flagsTone: Tone = open.some((f) => f.severity === "fault") ? "bad" : open.length > 0 ? "warn" : "ok";
  const toneOf = (s: Freshness | null): Tone | undefined => (s === "stopped" ? "bad" : s === "late" ? "warn" : s === "ok" ? "ok" : undefined);
  return (
    <>
      <Verdict status={x.state} detail={detail || undefined}>
        {headline}
      </Verdict>
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <StatTile label={t("summaryLatestData")} value={x.dataAge === null ? "—" : shortDuration(x.dataAge)} hint={t("summaryLatestDataHint")} tone={toneOf(x.dataState)} />
        <StatTile label={t("summaryStreaming")} value={t("summaryStreamingValue", { on: streaming, of: x.streams.length })} hint={t("summaryStreamingHint")} tone={x.streams.length === 0 ? undefined : toneOf(streaming === x.streams.length ? "ok" : streaming === 0 ? "stopped" : "late")} />
        <StatTile label={t("summaryFlags")} value={open.length} hint={t("summaryFlagsHint")} tone={flagsTone} />
        <StatTile label={t("summaryBattery")} value={x.soh?.battery_v == null ? "—" : `${formatNumber(x.soh.battery_v, { maximumFractionDigits: 1 })} V`} hint={x.soh ? t("summaryBatteryHint", { time: shortDuration(ageSeconds(x.soh.at, now) ?? 0) }) : t("summaryNoSoh")} tone={x.soh ? toneOf(batteryState(x.soh)) : undefined} />
      </div>
      <div className="mt-6 grid gap-6 xl:grid-cols-2">
        <Container title={t("stripTitle")} description={t("stripDescription")} actions={<Button variant="link" onClick={() => onOpen("data")}>{t("seeData")}</Button>}>
          <StreamStrip view={x} now={now} />
        </Container>
        <Container title={t("qualityTitle")} description={t("qualityDescription")} actions={<Button variant="link" onClick={() => onOpen("health")}>{t("seeHealth")}</Button>}>
          <QualityList view={x} now={now} />
        </Container>
      </div>
      {x.site && <StationLocation siteId={x.site.id} name={x.code} />}
    </>
  );
}

/** Battery, temperature and mass positions with their trends, the quality trend of the vertical channel, and every flag. */
export function StationHealth({ view: x, now }: { view: StationView; now: number }) {
  const t = useT(stationsMessages);
  const vertical = x.streams.find((s) => parseSid(s.sid)?.channel.endsWith("Z"))?.sid ?? x.streams[0]?.sid ?? null;
  return (
    <div className="flex flex-col gap-6">
      <SohPanel view={x} now={now} />
      <Container title={t("qualityTitle")} description={t("qualityDescription")}>
        <QualityList view={x} now={now} />
      </Container>
      {vertical && <QualityTrend sid={vertical} />}
    </div>
  );
}

/** What the station sends: every channel's state, and its segment files (GNSS, camera). */
export function StationData({ view: x, now }: { view: StationView; now: number }) {
  const t = useT(stationsMessages);
  return (
    <div className="flex flex-col gap-6">
      <Container title={t("stripTitle")} description={t("stripDescription")}>
        <StreamStrip view={x} now={now} />
      </Container>
      <SegmentFiles station={x.code} />
    </div>
  );
}

/** The agent's heartbeats and backlog over the last minutes. */
export function AgentActivity({ view: x, now, history: hist }: { view: StationView; now: number; history: Sample[] }) {
  const t = useT(stationsMessages);
  if (!x.agent || x.agentState === "unknown") return null;
  return (
    <div className="grid gap-6 xl:grid-cols-2">
      <Container title={t("heartbeatTitle")} description={t("heartbeatDescription")}>
        {hist.length > 0 ? (
          <Timeline
            label={t("heartbeatLabel", { station: x.code })}
            from={Math.min(hist[0]!.at, now - 5 * 60_000)}
            to={now}
            lanes={[
              {
                key: "heartbeat",
                label: x.code,
                segments: segments(hist, now).map((s) => ({ start: s.start, end: s.end, status: s.state, label: t("heartbeatSegment", { state: t(LEGEND[s.state]), time: shortDuration(((s.end ?? now) - s.start) / 1000) }) })),
              },
            ]}
          />
        ) : (
          <p className="text-sm text-fg-muted">{t("loadingStation")}</p>
        )}
      </Container>
      <Container title={t("backlogTrend")} description={t("heartbeatDescription")}>
        <div className="flex flex-wrap items-end justify-between gap-4 [&>svg]:min-w-0">
          <Sparkline values={hist.map((s) => s.pending)} label={t("backlogTrend")} width={320} height={40} formatValue={(v) => formatBytes(v)} />
          <span className="text-lg font-semibold tabular-nums text-fg">{formatBytes(x.agent.pending_bytes)}</span>
        </div>
      </Container>
    </div>
  );
}

function StreamStrip({ view: x, now }: { view: StationView; now: number }) {
  const t = useT(stationsMessages);
  return (
    <ul className="flex flex-wrap gap-2">
      {[...x.streams]
        .sort((a, b) => a.sid.localeCompare(b.sid))
        .map((s) => {
          const st = dataState(s, now);
          const p = parseSid(s.sid);
          const age = ageSeconds(s.archive_last_end ?? null, now);
          return (
            <li key={s.sid}>
              <Link
                to={`/live?ch=${encodeURIComponent(p?.code ?? s.sid)}`}
                aria-label={t("streamCell", { channel: p?.channel ?? s.sid, state: t(LEGEND[st]), age: ageText(age, st) })}
                title={s.archive_last_end ? formatDateTime(s.archive_last_end) : undefined}
                className="flex items-center gap-1.5 rounded-md border border-line px-2 py-1 text-xs hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-accent"
              >
                <StatusGlyph status={st} />
                <span className="font-mono">{p ? `${p.location ? `${p.location}.` : ""}${p.channel}` : s.sid}</span>
                <span className="text-fg-muted">{ageText(age, st)}</span>
              </Link>
            </li>
          );
        })}
      {x.agent?.channels.map((c) => (
        <li key={c.id}>
          <AgentChannelChip station={x.code} channel={c.id} />
        </li>
      ))}
    </ul>
  );
}

function QualityList({ view: x, now }: { view: StationView; now: number }) {
  const t = useT(stationsMessages);
  if (x.flags.length === 0) {
    return (
      <p className="flex items-center gap-2 text-sm text-fg-muted">
        <StatusGlyph status="ok" />
        {t("noFlags")}
      </p>
    );
  }
  return (
    <ul className="flex flex-col gap-2">
      {x.flags.map((f) => (
        <li key={`${f.sid}-${f.kind}`} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
          <SeverityBadge severity={f.severity} />
          <span className="text-fg">{t("flagOn", { kind: flagKind(t, f.kind), channel: parseSid(f.sid)?.channel ?? f.sid })}</span>
          <span className="text-xs text-fg-muted" title={formatDateTime(f.since)}>
            {t("flagSince", { time: shortDuration(ageSeconds(f.since, now) ?? 0) })}
          </span>
          {f.detail && <span className="text-xs text-fg-muted">{f.detail}</span>}
        </li>
      ))}
    </ul>
  );
}

function StationLocation({ siteId, name }: { siteId: string; name: string }) {
  const net = useNetwork();
  const navigate = useNavigate();
  const doc = net.data;
  if (!doc) return null;
  return (
    <div className="mt-6">
      <LocationPanel doc={doc} target={{ type: "site", id: siteId }} name={name} onSelect={(id) => id !== siteId && navigate(placePath(doc, id))} />
    </div>
  );
}

function AgentChannelChip({ station, channel }: { station: string; channel: string }) {
  const t = useT(stationsMessages);
  const gaps = useGaps(station, channel);
  const st: Freshness = gaps.data ? (gaps.data.count === 0 ? "unknown" : gaps.data.missing > 0 ? "late" : "ok") : "unknown";
  const word = gaps.data ? (gaps.data.count === 0 ? t("noSamplesYet") : gaps.data.missing > 0 ? t("gapsDetected") : t("complete")) : t("checkingSequence");
  return (
    <Link
      to={`/data?station=${encodeURIComponent(station)}&channel=${encodeURIComponent(channel)}`}
      aria-label={t("streamCell", { channel, state: t(LEGEND[st]), age: word })}
      className="flex items-center gap-1.5 rounded-md border border-line px-2 py-1 text-xs hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-accent"
    >
      <StatusGlyph status={st} />
      <span className="font-mono">{channel}</span>
      <span className="text-fg-muted">{word}</span>
    </Link>
  );
}

/** Availability and RMS against the baseline per minute, over 6 hours, from QC. */
function QualityTrend({ sid }: { sid: string }) {
  const t = useT(stationsMessages);
  const [win] = useState(() => {
    const to = new Date();
    return { from: new Date(to.getTime() - 6 * 3600_000).toISOString(), to: to.toISOString() };
  });
  const minutes = useQcMinutes(sid, win.from, win.to);
  const qc = useQc();
  const baseline = qc.data?.streams.find((s) => s.sid === sid)?.baseline_rms ?? null;
  const rows = minutes.data ?? [];
  const avail = rows.map((m) => (m.expected > 0 ? (100 * m.samples) / m.expected : null));
  const ratio = rows.map((m) => (baseline ? m.rms / baseline : null));
  const channel = parseSid(sid)?.channel ?? sid;
  return (
    <Container title={t("trendTitle")} description={t("trendDescription", { channel })}>
      {minutes.isPending ? (
        <Loading label={t("trendTitle")} />
      ) : rows.length === 0 ? (
        <p className="text-sm text-fg-muted">{t("trendNone")}</p>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <p className="mb-1 text-xs text-fg-muted">{t("availability")}</p>
            <Sparkline values={avail} label={t("availability")} width={360} height={40} formatValue={(v) => `${formatNumber(v, { maximumFractionDigits: 1 })}%`} />
          </div>
          {baseline ? (
            <div>
              <p className="mb-1 text-xs text-fg-muted">{t("rmsRatio")}</p>
              <Sparkline values={ratio} label={t("rmsRatio")} width={360} height={40} formatValue={(v) => `${formatNumber(v, { maximumFractionDigits: 1 })}×`} />
            </div>
          ) : null}
        </div>
      )}
    </Container>
  );
}

const TONE = { ok: "accent", late: "warn", stopped: "bad", unknown: "muted" } as const;

/** State of health: battery and temperature with their trends, mass positions, and SOH flags. */
function SohPanel({ view: x, now }: { view: StationView; now: number }) {
  const t = useT(stationsMessages);
  const soh = x.soh;
  const qcName = soh?.station ?? null;
  const hist = useSohHistory(qcName);
  const qc = useQc();
  const rows = hist.data ?? [];
  if (!soh) {
    return (
      <Container title={t("sohTitle")}>
        <p className="text-sm text-fg-muted">{t("sohNone")}</p>
      </Container>
    );
  }
  const bState = batteryState(soh);
  // Limits come from QC only (qc.SOHLimits); without them the panel shows values, not judgements.
  const limits = qc.data?.limits ?? null;
  const massLimit = limits?.mass_position_warning_pct ?? null;
  const age = ageSeconds(soh.at, now);
  const one = (v: number, unit: string) => `${formatNumber(v, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} ${unit}`;
  return (
    <Container
      title={t("sohTitle")}
      description={t("sohDescription")}
      actions={
        <span className="text-xs text-fg-muted" title={formatDateTime(soh.at)}>
          {t("sohReported", { time: shortDuration(age ?? 0) })}
        </span>
      }
    >
      <div className="grid gap-6 lg:grid-cols-3">
        <section aria-labelledby={`soh-bat-${x.code}`} className="flex min-w-0 flex-col gap-2">
          <h3 id={`soh-bat-${x.code}`} className="text-sm font-semibold text-fg">{t("sohBattery")}</h3>
          <p className="flex items-center gap-3">
            <span className="text-2xl font-semibold tabular-nums text-fg">{soh.battery_v !== null ? one(soh.battery_v, "V") : "—"}</span>
            <StatusBadge status={bState}>{conditionLabel(bState)}</StatusBadge>
          </p>
          {rows.length > 1 ? (
            <Sparkline values={downsample(rows, (r) => r.battery_v)} label={t("sohBatteryTrend")} width={280} height={40} tone={TONE[bState]} formatValue={(v) => one(v, "V")} />
          ) : (
            <p className="text-xs text-fg-muted">{hist.isPending ? t("loadingStation") : t("sohNoHistory")}</p>
          )}
          <p className="text-xs text-fg-muted">
            {limits?.battery_fault_v != null && limits.battery_warning_v != null
              ? t("sohThresholds", { fault: one(limits.battery_fault_v, "V"), warning: one(limits.battery_warning_v, "V") })
              : t("sohThresholdsQc")}
          </p>
        </section>
        <section aria-labelledby={`soh-temp-${x.code}`} className="flex min-w-0 flex-col gap-2">
          <h3 id={`soh-temp-${x.code}`} className="text-sm font-semibold text-fg">{t("sohTemperature")}</h3>
          <p className="text-2xl font-semibold tabular-nums text-fg">{soh.temperature_c !== null ? one(soh.temperature_c, "°C") : "—"}</p>
          {rows.length > 1 ? (
            <Sparkline values={downsample(rows, (r) => r.temperature_c)} label={t("sohTemperatureTrend")} width={280} height={40} formatValue={(v) => one(v, "°C")} />
          ) : (
            <p className="text-xs text-fg-muted">{hist.isPending ? t("loadingStation") : t("sohNoHistory")}</p>
          )}
          <p className="text-xs text-fg-muted">
            {limits?.temperature_low_c != null && limits.temperature_high_c != null
              ? t("sohTemperatureRange", { low: one(limits.temperature_low_c, "°C"), high: one(limits.temperature_high_c, "°C") })
              : t("sohThresholdsQc")}
          </p>
        </section>
        <section aria-labelledby={`soh-mass-${x.code}`} className="flex min-w-0 flex-col gap-2">
          <h3 id={`soh-mass-${x.code}`} className="text-sm font-semibold text-fg">{t("sohMass")}</h3>
          <MassPositionBars warnPct={massLimit} items={massComponents(soh.mass_position_pct).map((m) => ({ ...m, state: massState(m.pct, massLimit) }))} />
          <p className="text-xs text-fg-muted">{massLimit !== null ? t("sohMassHelp", { limit: massLimit }) : t("sohMassHelpQc")}</p>
        </section>
      </div>
      <div className="mt-4 border-t border-line pt-3">
        {x.sohFlags.length === 0 ? (
          <p className="flex items-center gap-2 text-sm text-fg-muted">
            <StatusGlyph status="ok" />
            {t("sohFlagsNone")}
          </p>
        ) : (
          <ul className="flex flex-col gap-2">
            {x.sohFlags.map((f) => (
              <li key={f.kind} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                <SeverityBadge severity={f.severity} />
                <span className="text-fg">{flagKind(t, f.kind)}</span>
                <span className="text-xs text-fg-muted" title={formatDateTime(f.since)}>
                  {t("flagSince", { time: shortDuration(ageSeconds(f.since, now) ?? 0) })}
                </span>
                {f.detail && <span className="text-xs text-fg-muted">{f.detail}</span>}
              </li>
            ))}
          </ul>
        )}
      </div>
    </Container>
  );
}
