import { useMemo, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router";
import { Pencil } from "lucide-react";
import { displayZone, formatRelative, zoneLabel } from "@openkaldera/app-sdk";
import { useRecordVolcano } from "@openkaldera/registry";
import { Button, ErrorState, Loading, Select, useNow } from "@openkaldera/ui";
import { useCamera, useFrames, useSeries, useVolcanoes } from "../api/client";
import { FRAME_ROI, type Camera, type Frame, type Sample } from "../api/schemas";
import { ThermalPage, useThermalPermissions, useTT } from "../shared/frame";
import { clock, degC, metricOf, Panel, rampColor, roiName, roiState, StateBadge, STATE_COLOR, when } from "../shared/ui";
import { ChartKey, TempChart } from "../visual/TempChart";
import { TempScale, ThermalFrame } from "../visual/ThermalFrame";
import { RoiEditor } from "./RoiEditor";

const WINDOWS = [6, 24, 72, 168] as const;

export function CameraPage() {
  const t = useTT();
  const sid = decodeURIComponent(useParams().sid ?? "");
  const cam = useCamera(sid);
  useRecordVolcano(cam.data?.volcano_id);
  const perms = useThermalPermissions();
  const [editing, setEditing] = useState(false);
  const body = (() => {
    if (cam.error) return <ErrorState error={cam.error} onRetry={() => void cam.refetch()} />;
    if (!cam.data) return <Loading label={t("loading")} />;
    return editing ? <RoiEditor cam={cam.data} onDone={() => setEditing(false)} /> : <CameraView cam={cam.data} />;
  })();
  const actions = cam.data && !editing && perms.can("thermal.cameras.update") ? <Button onClick={() => setEditing(true)}><Pencil aria-hidden className="size-4" />{t("editRegions")}</Button> : undefined;
  return (
    <ThermalPage title={cam.data?.label ?? t("cameraTitle")} description={cam.data ? t("cameraDescription", { station: cam.data.station, sid: cam.data.sid }) : undefined} actions={actions} needsVolcano={false}>
      <p className="-mt-2 mb-[var(--d-gap)] text-sm"><Link to="/thermal" className="text-link hover:underline">{t("backOverview")}</Link></p>
      {body}
    </ThermalPage>
  );
}

function CameraView({ cam }: { cam: Camera }) {
  const t = useTT();
  const now = useNow(60_000);
  const [params, setParams] = useSearchParams();
  const hours = WINDOWS.find((h) => String(h) === params.get("hours")) ?? 24;
  const to = new Date(Math.ceil(now / 60_000) * 60_000).toISOString();
  const from = new Date(Date.parse(to) - hours * 3_600_000).toISOString();
  const series = useSeries(cam.sid, from, to);
  const frames = useFrames(cam.sid, from, to);
  const vols = useVolcanoes();
  const z = vols.data?.find((v) => v.id === cam.volcano_id)?.tuning.anomaly_z ?? 4;
  const [picked, setPicked] = useState<{ sha: string; at: string } | null>(null);
  const [focus, setFocus] = useState<string | null>(null);
  const shownSha = picked?.sha ?? (cam.latest_frame?.status === "ok" ? cam.latest_frame.sha256 : null);
  const shownFrame = (frames.data ?? []).find((f) => f.sha256 === shownSha) ?? (cam.latest_frame?.sha256 === shownSha ? cam.latest_frame : null);
  // The regions as they read at the frame shown: the sample from that frame when one was picked.
  const atFrame = useMemo(() => {
    if (!picked || !series.data) return null;
    return new Map(series.data.series.map((s) => [s.roi, s.samples.find((x) => x.frame_sha256 === picked.sha) ?? null]));
  }, [picked, series.data]);
  const rois = cam.rois.map((r) => ({ ...r, latest: atFrame ? (atFrame.get(r.id) ?? null) : r.latest }));
  const pick = (s: Sample) => setPicked({ sha: s.frame_sha256, at: s.at });
  return (
    <div className="grid items-start gap-[min(1.25rem,var(--d-gap-l))] xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
      <div className="flex min-w-0 flex-col gap-[var(--d-gap)] xl:sticky xl:top-4">
        <Panel id="th-frame" title={picked ? t("frameAt", { when: when(picked.at), zone: zoneLabel(displayZone(), Date.parse(picked.at)) }) : t("latestFrame")} actions={
          <div className="flex items-center gap-2">
            {picked && <Button size="sm" variant="ghost" onClick={() => setPicked(null)}>{t("showLatest")}</Button>}
            {shownFrame && <span className="text-xs text-fg-muted">{t(`src_${shownFrame.source === "radiometric" ? "radiometric" : "palette"}`)}</span>}
          </div>
        }>
          <ThermalFrame sid={cam.sid} sha256={shownSha} rois={rois} label={cam.label} selected={focus}
            footer={shownFrame ? <TempScale lo={shownFrame.t_min} hi={shownFrame.t_max} /> : undefined} />
          {cam.latest_frame?.status === "failed" && !picked && <p role="status" className="mt-2 text-sm text-bad">{t("frameFailed", { error: cam.latest_frame.error })}</p>}
          <div className="mt-[var(--d-gap-s)]">
            {frames.data ? <FilmStrip frames={frames.data} shown={shownSha} onPick={(f) => setPicked({ sha: f.sha256, at: f.at })} /> : null}
          </div>
        </Panel>
        <Panel id="th-now" title={t("regionsNow")}>
          <ul className="grid gap-2 sm:grid-cols-2">
            {rois.map((r) => {
              const st = roiState(r, r.latest);
              return (
                <li key={r.id} className="flex items-center gap-[var(--d-gap-s)] rounded-lg border border-line px-[min(0.75rem,var(--d-pad))] py-2" onMouseEnter={() => setFocus(r.id)} onMouseLeave={() => setFocus(null)}>
                  <span aria-hidden className="h-8 w-1.5 shrink-0 rounded-full" style={{ background: STATE_COLOR[st] }} />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium text-fg">{roiName(t, r)}</p>
                    <p className="text-xs text-fg-muted">{t(`metric_${r.metric}`)}{r.threshold_c !== null ? ` · ${t("thresholdShort", { v: degC(r.threshold_c) })}` : ""}</p>
                  </div>
                  <div className="text-end">
                    <p className="text-lg font-semibold tabular-nums text-fg">{r.latest ? degC(metricOf(r.latest, r.metric), 1) : "—"}</p>
                    <StateBadge state={st} />
                  </div>
                </li>
              );
            })}
          </ul>
        </Panel>
      </div>
      <Panel id="th-series" title={t("seriesTitle")} actions={
        <Select aria-label={t("window")} width="auto" value={String(hours)} onChange={(e) => { const p = new URLSearchParams(params); p.set("hours", e.target.value); setParams(p, { replace: true }); }}
          options={WINDOWS.map((h) => ({ value: String(h), label: t("lastHours", { n: h }) }))} />
      }>
        {series.error ? <ErrorState error={series.error} onRetry={() => void series.refetch()} /> : !series.data ? <Loading label={t("loading")} /> : (
          <div className="flex flex-col gap-[var(--d-gap)]">
            <ChartKey z={z} />
            {series.data.series.map((s) => {
              const name = roiName(t, { id: s.roi, label: s.label });
              return (
                <section key={s.roi} aria-label={name} className="flex flex-col gap-1" onMouseEnter={() => setFocus(s.roi)} onMouseLeave={() => setFocus(null)}>
                  <div className="flex flex-wrap items-baseline gap-x-[var(--d-gap-s)]">
                    <h3 className="type-subheading text-fg">{name}</h3>
                    <span className="text-xs text-fg-muted">{t(`metric_${s.metric}`)} · {t("seriesCounts", { n: s.count, a: s.anomalies })}</span>
                  </div>
                  <TempChart samples={s.samples} metric={s.metric} threshold={s.threshold_c} from={series.data.from} to={series.data.to} label={name}
                    height={s.roi === FRAME_ROI ? 110 : 150} picked={picked?.sha ?? null} onPick={pick} z={z} />
                </section>
              );
            })}
            <p className="text-xs text-fg-muted">{t("pickHint")}</p>
          </div>
        )}
      </Panel>
    </div>
  );
}

/** The window's frames as a strip of hottest-pixel swatches, newest at the right; each opens its frame. */
function FilmStrip({ frames, shown, onPick }: { frames: Frame[]; shown: string | null; onPick: (f: Frame) => void }) {
  const t = useTT();
  const now = useNow(60_000);
  const list = [...frames].reverse().slice(-72);
  if (list.length === 0) return <p className="text-sm text-fg-muted">{t("noFramesWindow")}</p>;
  const temps = list.flatMap((f) => (f.t_max === null ? [] : [f.t_max]));
  const lo = Math.min(...temps), hi = Math.max(...temps);
  return (
    <div>
      <div role="group" aria-label={t("filmStrip")} className="flex h-10 items-stretch gap-px overflow-x-auto rounded-md">
        {list.map((f) => {
          const on = f.sha256 === shown;
          return (
            <button key={`${f.at}-${f.sha256}`} type="button" aria-pressed={on} disabled={f.status !== "ok"}
              aria-label={f.status === "ok" ? t("frameButton", { when: when(f.at), max: degC(f.t_max) }) : t("frameButtonFailed", { when: when(f.at) })}
              onClick={() => onPick(f)}
              className={`min-w-2 flex-1 focus-visible:outline-2 focus-visible:outline-accent ${on ? "outline-2 outline-offset-[-2px] outline-[var(--c-fg)]" : ""} ${f.status !== "ok" ? "bg-[repeating-linear-gradient(45deg,var(--c-bad-soft),var(--c-bad-soft)_3px,transparent_3px,transparent_6px)]" : ""}`}
              style={f.status === "ok" && f.t_max !== null ? { background: rampColor(f.t_max, lo, hi) } : undefined} />
          );
        })}
      </div>
      <div className="mt-1 flex justify-between text-xs text-fg-muted">
        <span>{clock(list[0]!.at)}</span>
        <span>{t("stripHint", { lo: degC(lo), hi: degC(hi) })}</span>
        <span>{formatRelative(list[list.length - 1]!.at, now)}</span>
      </div>
    </div>
  );
}
