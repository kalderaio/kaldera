import { useEffect, useState, type FormEvent } from "react";
import { Link } from "react-router";
import { AlertTriangle, Gauge } from "lucide-react";
import { useNotify } from "@openkaldera/app-sdk";
import { useLiveHealth, useLiveSettings, usePlatformPermissions, useSaveLiveSettings, type FeedHealth } from "@openkaldera/sdk";
import { Button, Container, EmptyState, ErrorState, Field, FieldError, inputClass, Loading, PageHeader, StatTile, StatusGlyph, useNow, type Freshness } from "@openkaldera/ui";
import { feedKey, type Cam } from "../cams";
import { liveHref } from "../links";
import { useCams } from "../shared/hooks";
import { useAppPath } from "../shared/ViewSwitch";
import { fmt } from "../text";
import { firstFrameScale, modeOf, offlineMinutesOf, summarize, type FeedMode } from "./health";
import { useStreamT } from "./streamMessages";

const MODE_KEY: Record<FeedMode, "modeWarm" | "modeHeld" | "modeOnDemand"> = { warm: "modeWarm", overLimit: "modeHeld", onDemand: "modeOnDemand" };

const secs = (ms: number) => fmt.count(Math.round(ms / 100) / 10);

/** Each managed feed's last day of viewing: how fast the first picture came, stalls, the link, key frames and cost. */
export function HealthPage() {
  const t = useStreamT();
  const q = useLiveHealth();
  const { cams } = useCams();
  const now = useNow(15_000);
  const byId = new Map(cams.filter((c) => c.feed).map((c) => [c.feed!.id, c]));
  return (
    <>
      <PageHeader title={t("healthTitle")} description={q.data ? t("healthWindow", { hours: q.data.window_hours }) : undefined} />
      {q.isPending ? (
        <Loading />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : (
        <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_20rem]">
          <div className="flex min-w-0 flex-col gap-4">
            {q.data.feeds.length === 0 ? (
              <EmptyState icon={Gauge} title={t("healthEmpty")} description={t("healthEmptyHint")} />
            ) : (
              <>
                <Summary feeds={q.data.feeds} now={now} offlineMinutes={q.data.offline_warn_minutes} />
                <FeedTable feeds={q.data.feeds} byId={byId} now={now} offlineMinutes={q.data.offline_warn_minutes} />
              </>
            )}
          </div>
          <SettingsPanel />
        </div>
      )}
    </>
  );
}

function Summary({ feeds, now, offlineMinutes }: { feeds: FeedHealth[]; now: number; offlineMinutes: number }) {
  const t = useStreamT();
  const s = summarize(feeds, now, offlineMinutes);
  const ms = (v: number | null) => (v === null ? "–" : t("seconds", { s: secs(v) }));
  return (
    <div className="grid grid-cols-2 gap-3 md:grid-cols-3 2xl:grid-cols-5">
      <StatTile label={t("tileFeeds")} value={fmt.count(s.feeds)} />
      <StatTile label={t("tileWarm")} value={fmt.count(s.warm)} hint={t("tileWarmCost", { kbps: fmt.count(s.warmKbps) })} />
      <StatTile label={t("tileFirstFrame")} value={ms(s.firstFrameP50)} hint={t("tileFirstFrameSplit", { warm: ms(s.warmP50), cold: ms(s.coldP50) })} />
      <StatTile label={t("tileSlowKeyframes")} value={fmt.count(s.slowKeyframes)} tone={s.slowKeyframes ? "warn" : "ok"} />
      <StatTile label={t("tileOffline")} value={fmt.count(s.offline)} tone={s.offline ? "bad" : "ok"} />
    </div>
  );
}

function statusOf(f: FeedHealth, now: number, offlineMinutes: number): Freshness {
  if (offlineMinutesOf(f, now) >= offlineMinutes) return "stopped";
  if (f.keyframe_slow || f.stalls_per_min >= 1) return "late";
  return f.sessions ? "ok" : "unknown";
}

function FeedTable({ feeds, byId, now, offlineMinutes }: { feeds: FeedHealth[]; byId: Map<string, Cam>; now: number; offlineMinutes: number }) {
  const t = useStreamT();
  const path = useAppPath();
  const max = firstFrameScale(feeds);
  const cell = "px-3 py-2 align-top";
  return (
    <Container title={t("navHealthTitle")} flush>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[60rem] text-sm">
          <thead className="text-xs text-fg-muted">
            <tr className="border-b border-line">
              {(["colFeed", "colMode", "colBitrate", "colFirstFrame", "colStalls", "colLink", "colPicture", "colKeyframe", "colSessions"] as const).map((k, i) => (
                <th key={k} scope="col" className={`py-2 text-start font-medium ${i === 0 ? "ps-4 pe-3" : "px-3"}`}>
                  {t(k)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {feeds.map((f) => {
              const cam = byId.get(f.id);
              const off = offlineMinutesOf(f, now);
              return (
                <tr key={f.id} className="border-b border-line last:border-0">
                  <td className={`${cell} ps-4`}>
                    <div className="flex items-center gap-2">
                      <StatusGlyph status={statusOf(f, now, offlineMinutes)} size={10} />
                      <Link to={path(liveHref(feedKey(f.id)))} className="font-medium text-fg hover:underline">
                        {cam?.name ?? f.id}
                      </Link>
                    </div>
                    <p className="ps-[18px] text-xs text-fg-muted">{cam?.place ?? f.id}</p>
                    {f.offline_since && off >= 1 && <p className={`ps-[18px] text-xs ${off >= offlineMinutes ? "text-bad" : "text-fg-muted"}`}>{t("offlineFor", { minutes: off })}</p>}
                  </td>
                  <td className={`${cell} text-xs`}>{t(MODE_KEY[modeOf(f)])}</td>
                  <td className={`${cell} tabular-nums`}>
                    {f.kbps === null ? "–" : t("kbps", { kbps: fmt.count(f.kbps) })}
                    {f.sub_kbps !== null && <p className="text-xs text-fg-muted">{t("subKbps", { kbps: fmt.count(f.sub_kbps) })}</p>}
                  </td>
                  <td className={cell}>
                    {f.first_frame_p50_ms === null ? (
                      <span className="text-xs text-fg-muted">{t("noData")}</span>
                    ) : (
                      <>
                        <FirstFrameBar p50={f.first_frame_p50_ms} p95={f.first_frame_p95_ms} max={max} />
                        <p className="text-xs tabular-nums text-fg-muted">
                          {t("firstFrameRange", { p50: t("seconds", { s: secs(f.first_frame_p50_ms) }), p95: t("seconds", { s: secs(f.first_frame_p95_ms ?? f.first_frame_p50_ms) }) })}
                        </p>
                      </>
                    )}
                  </td>
                  <td className={`${cell} tabular-nums`}>
                    {t("stallsPerMin", { n: fmt.count(f.stalls_per_min) })}
                    <p className="text-xs text-fg-muted">{t("frozen", { pct: fmt.count(f.freeze_pct) })}</p>
                  </td>
                  <td className={`${cell} tabular-nums`}>{f.rtt_ms === null ? "–" : t("rtt", { ms: fmt.count(f.rtt_ms) })}</td>
                  <td className={`${cell} tabular-nums`}>
                    {f.width ? t("resolution", { w: f.width, h: f.height }) : "–"}
                    {f.fps !== null && <p className="text-xs text-fg-muted">{t("fps", { fps: fmt.count(f.fps) })}</p>}
                  </td>
                  <td className={`${cell} max-w-64`}>
                    {f.keyframe_ms === null ? (
                      "–"
                    ) : f.keyframe_slow ? (
                      <>
                        <span className="inline-flex items-center gap-1 font-medium text-warn">
                          <AlertTriangle aria-hidden className="size-3.5" />
                          {t("keyframeSlow", { s: secs(f.keyframe_ms) })}
                        </span>
                        <p className="text-xs text-fg-muted">{t("keyframeSlowHint", { s: secs(f.keyframe_ms) })}</p>
                      </>
                    ) : (
                      <span className="tabular-nums">{t("keyframeOk", { s: secs(f.keyframe_ms) })}</span>
                    )}
                  </td>
                  <td className={`${cell} pe-4 text-xs text-fg-muted`}>
                    <span className="text-sm text-fg">{t("sessionsCount", { count: f.sessions })}</span>
                    {f.failed > 0 && <p className="text-bad">{t("failedCount", { count: fmt.count(f.failed) })}</p>}
                    {f.hls_sessions > 0 && <p>{t("hlsCount", { count: fmt.count(f.hls_sessions) })}</p>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="border-t border-line px-4 py-2 text-xs text-fg-muted">{t("firstFrameScale", { max: t("seconds", { s: secs(max) }) })}</p>
    </Container>
  );
}

/** The median as a bar and the 95th percentile as a tick, on one scale for every feed. */
function FirstFrameBar({ p50, p95, max }: { p50: number; p95: number | null; max: number }) {
  const x = (v: number) => Math.min(100, (v / max) * 100);
  const tone = p50 <= 1000 ? "bg-ok" : p50 <= 3000 ? "bg-warn" : "bg-bad";
  return (
    <div aria-hidden className="relative my-1 h-2 w-36 rounded-sm bg-surface-2">
      <span className={`absolute inset-y-0 start-0 rounded-sm ${tone}`} style={{ width: `${Math.max(2, x(p50))}%` }} />
      {p95 !== null && <span className="absolute -inset-y-0.5 w-0.5 bg-fg" style={{ insetInlineStart: `calc(${x(p95)}% - 1px)` }} />}
    </div>
  );
}

function SettingsPanel() {
  const t = useStreamT();
  const notify = useNotify();
  const read = useLiveSettings();
  const perms = usePlatformPermissions(["live.settings.update"]);
  const save = useSaveLiveSettings();
  const can = perms.can("live.settings.update");
  const [form, setForm] = useState({ warm: "2", offline: "10", sessions: "6" });
  useEffect(() => {
    if (read.data) setForm({ warm: String(read.data.warm_per_site), offline: String(read.data.offline_warn_minutes), sessions: String(read.data.page_sessions) });
  }, [read.data]);
  if (read.isError) return null;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate(
      { warm_per_site: Number(form.warm), offline_warn_minutes: Number(form.offline), page_sessions: Number(form.sessions) },
      { onSuccess: () => notify({ type: "success", header: t("settingsSaved") }) },
    );
  };
  const num = (key: keyof typeof form, min: number, max: number) => (
    <input type="number" inputMode="numeric" min={min} max={max} required disabled={!can} className={`${inputClass} tabular-nums`} value={form[key]} onChange={(e) => setForm((f) => ({ ...f, [key]: e.target.value }))} />
  );
  return (
    <Container title={t("settingsTitle")} description={t("settingsHint")} className="self-start">
      {read.isPending ? (
        <Loading />
      ) : (
        <form onSubmit={submit} className="flex flex-col gap-3">
          <Field label={t("settingWarm")} hint={t("settingWarmHint")}>
            {num("warm", 0, 20)}
          </Field>
          <Field label={t("settingOffline")} hint={t("settingOfflineHint")}>
            {num("offline", 1, 1440)}
          </Field>
          <Field label={t("settingSessions")} hint={t("settingSessionsHint")}>
            {num("sessions", 1, 16)}
          </Field>
          {save.error && <FieldError id="live-settings-error">{save.error.message}</FieldError>}
          {can ? (
            <Button type="submit" variant="primary" disabled={save.isPending} className="self-start">
              {t("settingsSave")}
            </Button>
          ) : (
            <p className="text-xs text-fg-muted">{t("settingsReadOnly")}</p>
          )}
        </form>
      )}
    </Container>
  );
}
