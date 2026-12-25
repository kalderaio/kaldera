/**
 * Similar events: the event's nearest neighbours by waveform correlation from the similarity service, each window
 * aligned on the current event by cross-correlation and drawn over it, with the service's and the aligned CC. A
 * click opens the neighbour.
 */
import { useEffect, useMemo, useState } from "react";
import clsx from "clsx";
import { formatNumber, useT } from "@kalderaio/app-sdk";
import { fieldClassXs, PanelSection } from "@kalderaio/ui";
import { dataKey, netStaOf } from "@kalderaio/wavecharts";
import { useQueryClient } from "@tanstack/react-query";
import { fetchEvent, useSimilarEvents, type CatalogEvent } from "../../../api";
import { pickerMessages } from "../../../messages";
import { localTime } from "../../../shared/util";
import { refineSettings } from "../../tools/refine";
import type { DockContext } from "../context";
import { linePath, PanelNote, ROW } from "./toolkit";

const LIMIT = 10;
type Snip = { y: Float32Array; start: number; stepMs: number };
type Row = { id: string; time: string | null; cc: number; aligned: number | null; snip: Snip | null; t0: number };

/** The stream to compare on: a reference station's (the similarity channel), else the first track. */
function streamFor(ctx: DockContext, stations: string[]): string | null {
  const ch = ctx.volcano?.similarity?.channel ?? "HHZ";
  const want = ch.split("");
  for (const st of stations) {
    const sid = ctx.available.find((s) => netStaOf(s) === st && s.endsWith(`_${want.join("_")}`));
    if (sid) return sid;
  }
  return ctx.tracks.find((tr) => tr.sid.endsWith("Z"))?.sid ?? ctx.tracks[0]?.sid ?? null;
}

const anchorOf = (e: CatalogEvent, sid: string) => {
  const p = e.picks.find((x) => x.sid === sid && x.phase === "P") ?? e.picks.filter((x) => x.phase === "P").sort((a, b) => a.time.localeCompare(b.time))[0];
  return p ? Date.parse(p.time) : Date.parse(e.time);
};

export function SimilarPanel({ ctx }: { ctx: DockContext }) {
  const t = useT(pickerMessages);
  const qc = useQueryClient();
  const id = ctx.event?.id ?? null;
  const q = useSimilarEvents(id);
  const s = refineSettings(ctx.volcano);
  const [chosenSid, setChosenSid] = useState<string | null>(null);
  const sid = chosenSid ?? (q.data ? streamFor(ctx, q.data.stations) : null);
  const [rows, setRows] = useState<Row[] | null>(null);
  const [current, setCurrent] = useState<{ snip: Snip | null; t0: number } | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const neighbours = useMemo(() => (q.data?.similar ?? []).slice(0, LIMIT), [q.data]);
  const spanMs = s.preMs + s.postMs;

  useEffect(() => {
    if (!ctx.event || !sid || neighbours.length === 0) {
      setRows(null);
      return;
    }
    let live = true;
    setRows(null);
    const ev = ctx.event;
    void (async () => {
      const evs = await Promise.all(neighbours.map((n) => fetchEvent(qc, n.event).catch(() => null)));
      const a0 = anchorOf(ev, sid) - s.preMs;
      const anchors = evs.map((e) => (e ? anchorOf(e, sid) - s.preMs : null));
      const lag = s.maxLagMs * 2;
      await Promise.allSettled([
        ctx.client.fetchWaveformCached(dataKey(sid), sid, Math.floor(a0 - 3000), Math.ceil(a0 + spanMs + 3000), true),
        ...anchors.map((t0) => (t0 === null ? Promise.resolve(null) : ctx.client.fetchWaveformCached(dataKey(sid), sid, Math.floor(t0 - lag - 3000), Math.ceil(t0 + spanMs + lag + 3000), true))),
      ]);
      const res = await ctx.client.xcorr(
        anchors.map((t0) => ({ ref: { key: dataKey(sid), t0: a0, t1: a0 + spanMs }, key: dataKey(sid), t0: t0 ?? 0, maxLagMs: lag })),
        s.filter,
      );
      const starts = anchors.map((t0, i) => (t0 === null ? null : t0 + (res[i]?.shiftMs ?? 0)));
      const snips = await ctx.client.snippets(
        [{ key: dataKey(sid), t0: a0, t1: a0 + spanMs }, ...starts.map((t0) => ({ key: dataKey(sid), t0: t0 ?? 0, t1: (t0 ?? 0) + spanMs }))],
        s.filter,
        240,
      );
      if (!live) return;
      setCurrent({ snip: snips[0] ?? null, t0: a0 });
      setRows(neighbours.map((n, i) => ({ id: n.event, time: n.time, cc: n.cc, aligned: res[i]?.cc ?? null, snip: starts[i] === null ? null : (snips[i + 1] ?? null), t0: starts[i] ?? 0 })));
    })();
    return () => {
      live = false;
    };
  }, [ctx.event?.id, sid, neighbours]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!id) return <PanelNote title={t("smUnsaved")} body={t("smUnsavedBody")} />;
  if (q.isPending) return <PanelNote title={t("dockLoading")} />;
  if (q.isError) return <PanelNote title={t("rfSimilarDown")} />;
  if (!q.data) return <PanelNote title={t("rfNotProcessed")} body={t("smNotProcessedBody")} />;
  if (neighbours.length === 0) return <PanelNote title={t("smNone")} body={t("smNoneBody")} />;

  const W = 320;
  const H = 96;
  const stations = q.data.stations.map((st) => ctx.available.find((x) => netStaOf(x) === st && x.endsWith("Z"))).filter((x): x is string => !!x);
  const choices = [...new Set([...(sid ? [sid] : []), ...stations, ...ctx.tracks.map((tr) => tr.sid)])];
  const ccFmt = (v: number | null) => (v === null ? "–" : formatNumber(v, { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
  const open = (eid: string) => ctx.openEventById(eid);

  return (
    <div className="flex flex-col text-sm">
      <div className="flex items-center gap-[var(--d-gap-s)] border-b border-line p-[var(--d-pad)] text-xs">
        <label className="flex min-w-0 flex-1 items-center gap-1.5">
          <span className="shrink-0 text-fg-muted">{t("smStream")}</span>
          <select className={clsx(fieldClassXs, "flex-1")} value={sid ?? ""} onChange={(e) => setChosenSid(e.target.value)}>
            {choices.map((c) => (
              <option key={c} value={c}>{c.replace(/^FDSN:/, "").replace(/_+/g, ".")}</option>
            ))}
          </select>
        </label>
        {q.data.family && <span className="shrink-0 text-fg-muted">{t("rfFamily", { id: q.data.family })}</span>}
      </div>
      <PanelSection title={t("secOverlay")} storageKey="picker.dock.similar.overlay">
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="block h-24 w-full rounded bg-surface-2" role="img" aria-label={t("smOverlay", { count: rows?.length ?? 0 })}>
          <line x1={(s.preMs / spanMs) * W} x2={(s.preMs / spanMs) * W} y1={0} y2={H} stroke="var(--c-fg-subtle)" strokeDasharray="3 2" />
          {rows?.map((r) =>
            r.snip ? (
              <path key={r.id} d={linePath(r.snip.y, r.snip.start - r.t0, r.snip.stepMs, 0, spanMs, W, H)} fill="none" vectorEffect="non-scaling-stroke" stroke={hover === r.id ? "var(--c-warn)" : "var(--c-fg-muted)"} strokeOpacity={hover === r.id ? 1 : 0.35} strokeWidth={hover === r.id ? 2 : 1} />
            ) : null,
          )}
          {current?.snip && <path d={linePath(current.snip.y, current.snip.start - current.t0, current.snip.stepMs, 0, spanMs, W, H)} fill="none" vectorEffect="non-scaling-stroke" stroke="var(--c-accent)" strokeWidth={2} />}
        </svg>
      </PanelSection>
      <PanelSection title={t("smList")} summary={t("secEvents", { count: neighbours.length })} storageKey="picker.dock.similar.list">
        {!rows && <p role="status" className="text-xs text-fg-muted">{t("smAligning")}</p>}
        <ul className="flex flex-col" aria-label={t("smList")}>
          {(rows ?? neighbours.map((n) => ({ id: n.event, time: n.time, cc: n.cc, aligned: null, snip: null, t0: 0 }))).map((r) => (
            <li key={r.id}>
              <button
                type="button"
                onClick={() => open(r.id)}
                onMouseEnter={() => setHover(r.id)}
                onMouseLeave={() => setHover(null)}
                onFocus={() => setHover(r.id)}
                onBlur={() => setHover(null)}
                className={clsx(ROW, "w-full text-start hover:bg-surface-2")}
                aria-label={t("smOpen", { time: r.time ? localTime(r.time, ctx.timeZone) : r.id })}
              >
                <span className="w-[8.5rem] shrink-0 truncate font-mono text-fg">{r.time ? localTime(r.time, ctx.timeZone).slice(0, 19) : r.id.slice(0, 8)}</span>
                <svg viewBox="0 0 120 20" preserveAspectRatio="none" className="h-5 min-w-0 flex-1" aria-hidden>
                  {current?.snip && <path d={linePath(current.snip.y, current.snip.start - current.t0, current.snip.stepMs, 0, spanMs, 120, 20)} fill="none" vectorEffect="non-scaling-stroke" stroke="var(--c-accent)" strokeOpacity={0.5} />}
                  {r.snip && <path d={linePath(r.snip.y, r.snip.start - r.t0, r.snip.stepMs, 0, spanMs, 120, 20)} fill="none" vectorEffect="non-scaling-stroke" stroke="var(--c-fg)" />}
                </svg>
                <span className="w-10 shrink-0 text-end text-fg" title={t("smCcService")}>{ccFmt(r.cc)}</span>
                <span className={clsx("w-10 shrink-0 text-end", (r.aligned ?? 0) >= s.minCc ? "text-ok" : "text-fg-muted")} title={t("smCcAligned")}>{ccFmt(r.aligned)}</span>
              </button>
            </li>
          ))}
        </ul>
      </PanelSection>
      <PanelSection title={t("secAbout")} storageKey="picker.dock.similar.about" defaultOpen={false}>
        <p className="text-xs text-fg-muted">{t("smLegend", { band: s.filter.replace(/^bp:/, "").replace(":", "–") })}</p>
        <p className="mt-1 text-xs text-fg-muted">{t("smColumns")}</p>
      </PanelSection>
    </div>
  );
}
