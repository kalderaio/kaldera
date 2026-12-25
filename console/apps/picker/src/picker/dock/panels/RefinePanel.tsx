/**
 * Pick refinement by cross-correlation: the event's P and S picks aligned on reference events (its family and its
 * best-correlated events, or ones the analyst names), with the proposed shift and CC per pick, accepted one by one
 * or all at once.
 */
import { useMemo, useState } from "react";
import clsx from "clsx";
import { Check, CheckCheck, Play, Plus } from "lucide-react";
import { formatNumber, useT } from "@openkaldera/app-sdk";
import { Button, fieldClassXs, IconButton, PanelSection } from "@openkaldera/ui";
import { dataKey } from "@openkaldera/wavecharts";
import { useQueryClient } from "@tanstack/react-query";
import { fetchEvent, useSimilarEvents, type CatalogEvent } from "../../../api";
import { pickerMessages } from "../../../messages";
import { localTime } from "../../../shared/util";
import { applyProposals, combine, pairings, refineSettings, type Pairing, type Proposal } from "../../tools/refine";
import type { DockContext } from "../context";
import { linePath, PANEL_TOP, PanelNote, ROW, signed } from "./toolkit";

type Overlay = { ref: { y: Float32Array; start: number; stepMs: number } | null; cur: { y: Float32Array; start: number; stepMs: number } | null; t0: number; refT0: number };

const DEFAULT_REFS = 3;

export function RefinePanel({ ctx }: { ctx: DockContext }) {
  const t = useT(pickerMessages);
  const qc = useQueryClient();
  const s = refineSettings(ctx.volcano);
  const id = ctx.event?.id ?? null;
  const similar = useSimilarEvents(id);
  const [chosen, setChosen] = useState<Set<string> | null>(null);
  const [extra, setExtra] = useState<string[]>([]);
  const [typed, setTyped] = useState("");
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ proposals: Map<string, Proposal>; overlays: Map<string, Overlay>; base: Map<string, number> } | null>(null);
  const [accepted, setAccepted] = useState<Set<string>>(new Set());

  const candidates = useMemo(() => {
    const list = (similar.data?.similar ?? []).map((x) => ({ id: x.event, time: x.time, cc: x.cc as number | null }));
    for (const e of extra) if (!list.some((x) => x.id === e)) list.push({ id: e, time: null, cc: null });
    return list;
  }, [similar.data, extra]);
  const picked = chosen ?? new Set(candidates.filter((c) => (c.cc ?? 0) >= s.minCc).slice(0, DEFAULT_REFS).map((c) => c.id));

  if (!ctx.window || ctx.picks.length === 0) return <PanelNote title={t("rfNoPicks")} body={t("rfNoPicksBody")} />;

  const run = async () => {
    setRunning(true);
    setError(null);
    setAccepted(new Set());
    try {
      const refs = (await Promise.all([...picked].map((r) => fetchEvent(qc, r).catch(() => null)))).filter((e): e is CatalogEvent => !!e);
      const pairs: Pairing[] = pairings(ctx.picks, refs);
      if (pairs.length === 0) {
        setResult({ proposals: new Map(), overlays: new Map(), base: new Map() });
        return;
      }
      const lag = s.maxLagMs + 200;
      const windows = pairs.flatMap((p) => [
        { sid: p.sid, t0: p.refTime - s.preMs - 2000, t1: p.refTime + s.postMs + 2000 },
        { sid: p.sid, t0: p.time - s.preMs - lag - 2000, t1: p.time + s.postMs + lag + 2000 },
      ]);
      await Promise.allSettled(windows.map((w) => ctx.client.fetchWaveformCached(dataKey(w.sid), w.sid, Math.floor(w.t0), Math.ceil(w.t1), true)));
      const res = await ctx.client.xcorr(
        pairs.map((p) => ({ ref: { key: dataKey(p.sid), t0: p.refTime - s.preMs, t1: p.refTime + s.postMs }, key: dataKey(p.sid), t0: p.time - s.preMs, maxLagMs: s.maxLagMs })),
        s.filter,
      );
      const proposals = combine(pairs, res, s.minCc);
      // The best reference of each pick, drawn over the pick's window as it would be after the shift.
      const overlays = new Map<string, Overlay>();
      const items: { key: string; t0: number; t1: number }[] = [];
      const owners: { pick: string; which: "ref" | "cur"; t0: number; refT0: number }[] = [];
      for (const [pickId, q] of proposals) {
        const best = [...q.perRef].sort((a, b) => b.cc - a.cc)[0];
        const pr = pairs.find((p) => p.pickId === pickId && p.refEvent === best?.event);
        if (!best || !pr) continue;
        const refT0 = pr.refTime - s.preMs;
        const t0 = pr.time + (q.refs > 0 ? q.shiftMs : best.shiftMs) - s.preMs;
        items.push({ key: dataKey(pr.sid), t0: refT0, t1: refT0 + s.preMs + s.postMs }, { key: dataKey(pr.sid), t0, t1: t0 + s.preMs + s.postMs });
        owners.push({ pick: pickId, which: "ref", t0, refT0 }, { pick: pickId, which: "cur", t0, refT0 });
      }
      const snips = await ctx.client.snippets(items, s.filter, 160);
      owners.forEach((o, i) => {
        const cur = overlays.get(o.pick) ?? { ref: null, cur: null, t0: o.t0, refT0: o.refT0 };
        cur[o.which] = snips[i] ?? null;
        overlays.set(o.pick, cur);
      });
      setResult({ proposals, overlays, base: new Map(ctx.picks.map((p) => [p.id, p.time])) });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setRunning(false);
    }
  };

  const accept = (ids: string[]) => {
    if (!result) return;
    const fresh = ids.filter((pid) => !accepted.has(pid) && result.base.get(pid) === ctx.picks.find((p) => p.id === pid)?.time);
    if (fresh.length === 0) return;
    ctx.editPicks((ps) => applyProposals(ps, result.proposals, new Set(fresh)));
    setAccepted((a) => new Set([...a, ...fresh]));
  };

  const rows = result ? ctx.picks.filter((p) => result.proposals.has(p.id)) : [];
  const acceptable = rows.filter((p) => (result?.proposals.get(p.id)?.refs ?? 0) > 0 && !accepted.has(p.id)).map((p) => p.id);
  const fmtMs = (v: number) => `${signed(v, Math.abs(v) < 10 ? 1 : 0)} ${t("rfMs")}`;
  const label = (sid: string) => ctx.tracks.find((x) => x.sid === sid)?.label ?? sid.replace(/^FDSN:/, "");

  return (
    <div className="flex flex-col text-sm">
      <div className={PANEL_TOP}>
        <div className="flex flex-wrap gap-[var(--d-gap-s)]">
          <Button size="xs" variant="primary" loading={running} disabled={running || picked.size === 0} onClick={() => void run()}>
            <Play aria-hidden className="size-3.5" />
            {t("rfRun")}
          </Button>
          {result && acceptable.length > 0 && !ctx.readOnly && (
            <Button size="xs" variant="secondary" onClick={() => accept(acceptable)}>
              <CheckCheck aria-hidden className="size-3.5" />
              {t("rfAcceptAll", { count: acceptable.length })}
            </Button>
          )}
        </div>
        {error && <p role="alert" className="text-xs text-bad">{error}</p>}
        {result && rows.length === 0 && <p className="text-xs text-fg-muted">{t("rfNoPairs")}</p>}
      </div>
      <PanelSection
        title={similar.data?.family ? `${t("rfReferences")} · ${t("rfFamily", { id: similar.data.family })}` : t("rfReferences")}
        summary={t("secChosen", { count: picked.size })}
        storageKey="picker.dock.refine.references"
      >
        {!id && <p className="text-xs text-fg-muted">{t("rfUnsaved")}</p>}
        {id && similar.isPending && <p className="text-xs text-fg-muted">{t("dockLoading")}</p>}
        {id && similar.isError && <p className="text-xs text-warn">{t("rfSimilarDown")}</p>}
        {id && similar.data === null && <p className="text-xs text-fg-muted">{t("rfNotProcessed")}</p>}
        <ul className="flex max-h-44 flex-col overflow-y-auto">
          {candidates.map((c) => (
            <li key={c.id}>
              <label className={ROW}>
                <input
                  type="checkbox"
                  className="size-3.5 shrink-0 accent-accent"
                  checked={picked.has(c.id)}
                  onChange={() => {
                    const next = new Set(picked);
                    if (next.has(c.id)) next.delete(c.id);
                    else next.add(c.id);
                    setChosen(next);
                  }}
                />
                <span className="min-w-0 flex-1 truncate font-mono text-fg">{c.time ? localTime(c.time, ctx.timeZone).slice(0, 19) : c.id.slice(0, 8)}</span>
                {c.cc !== null && (
                  <span className="flex w-20 items-center gap-1">
                    <span aria-hidden className="h-1.5 flex-1 rounded-full bg-surface-2">
                      <span className="block h-1.5 rounded-full bg-accent" style={{ width: `${Math.max(0, c.cc) * 100}%` }} />
                    </span>
                    <span className="text-fg-muted">{formatNumber(c.cc, { maximumFractionDigits: 2, minimumFractionDigits: 2 })}</span>
                  </span>
                )}
              </label>
            </li>
          ))}
        </ul>
        <form
          className="mt-1 flex gap-1"
          onSubmit={(e) => {
            e.preventDefault();
            const v = typed.trim();
            if (!v) return;
            setExtra((x) => [...x, v]);
            setChosen(new Set([...picked, v]));
            setTyped("");
          }}
        >
          <input className={clsx(fieldClassXs, "w-full")} value={typed} onChange={(e) => setTyped(e.target.value)} placeholder={t("rfAddPlaceholder")} aria-label={t("rfAdd")} />
          <IconButton size="xs" variant="secondary" type="submit" label={t("rfAdd")} icon={Plus} />
        </form>
      </PanelSection>
      {rows.length > 0 && (
        <PanelSection title={t("rfProposals")} summary={t("secPicks", { count: rows.length })} storageKey="picker.dock.refine.proposals">
          <ul className="flex flex-col divide-y divide-line" aria-label={t("rfProposals")}>
            {rows.map((p) => {
              const q = result!.proposals.get(p.id)!;
              const ov = result!.overlays.get(p.id);
              const done = accepted.has(p.id);
              return (
                <li key={p.id} className="flex items-center gap-1.5 py-0.5 text-xs tabular-nums">
                  <span className={clsx("inline-flex size-5 shrink-0 items-center justify-center rounded font-bold text-white", p.phase === "P" ? "bg-accent" : "bg-warn")}>{p.phase}</span>
                  <div className="min-w-0 flex-1">
                    <div className="flex h-5 items-center gap-2">
                      <span className="truncate font-semibold text-fg">{label(p.sid)}</span>
                      <span className={clsx(q.refs === 0 ? "text-fg-muted" : Math.abs(q.shiftMs) > 50 ? "text-warn" : "text-fg")}>{q.refs > 0 ? fmtMs(q.shiftMs) : t("rfLowCc")}</span>
                      <span className="ms-auto text-fg-muted">{t("rfCc", { cc: formatNumber(q.cc, { maximumFractionDigits: 2, minimumFractionDigits: 2 }), refs: q.refs })}</span>
                    </div>
                    {ov && <OverlaySpark ov={ov} preMs={s.preMs} spanMs={s.preMs + s.postMs} label={t("rfOverlay", { station: label(p.sid) })} />}
                  </div>
                  {!ctx.readOnly && (
                    <Button size="xs" variant={done ? "ghost" : "secondary"} disabled={done || q.refs === 0} onClick={() => accept([p.id])} aria-label={t("rfAcceptOne", { phase: p.phase, station: label(p.sid) })}>
                      <Check aria-hidden className="size-3.5" />
                      {done ? t("rfAccepted") : t("rfAccept")}
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        </PanelSection>
      )}
      <PanelSection title={t("secMethod")} storageKey="picker.dock.refine.method" defaultOpen={false}>
        <p className="text-xs text-fg-muted">{t("rfIntro", { band: s.filter.replace(/^bp:/, "").replace(":", "–"), lag: s.maxLagMs, cc: s.minCc })}</p>
      </PanelSection>
    </div>
  );
}

/** The reference (grey) and the pick's window after the shift (accent), with the pick at the dashed line. */
function OverlaySpark({ ov, preMs, spanMs, label }: { ov: Overlay; preMs: number; spanMs: number; label: string }) {
  const W = 200;
  const H = 22;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="h-[22px] w-full" role="img" aria-label={label}>
      <line x1={(preMs / spanMs) * W} x2={(preMs / spanMs) * W} y1={0} y2={H} stroke="var(--c-fg-subtle)" strokeDasharray="2 2" />
      {ov.ref && <path d={linePath(ov.ref.y, ov.ref.start - ov.refT0, ov.ref.stepMs, 0, spanMs, W, H)} stroke="var(--c-fg-subtle)" strokeWidth={1.5} fill="none" vectorEffect="non-scaling-stroke" />}
      {ov.cur && <path d={linePath(ov.cur.y, ov.cur.start - ov.t0, ov.cur.stepMs, 0, spanMs, W, H)} stroke="var(--c-accent)" strokeWidth={1.25} fill="none" vectorEffect="non-scaling-stroke" />}
    </svg>
  );
}
