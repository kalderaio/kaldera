/**
 * Where is the ground moving, between the GNSS stations? An InSAR dataset as a map over the stations with a time
 * slider, a profile drawn across it, and the series at a point or station beside GNSS on the line of sight.
 */
import { useEffect, useMemo, useState, type CSSProperties, type MouseEvent } from "react";
import { Lock, Pause, Play, Trash2, Upload } from "lucide-react";
import { formatDateTime, formatNumber, useNotify } from "@openkaldera/app-sdk";
import { Button, ConfirmDialog, EmptyState, ErrorState, Loading, Select } from "@openkaldera/ui";
import { useSolutions, useStations } from "../api/client";
import type { Station } from "../api/schemas";
import { timeTicks } from "../model/ticks";
import { DfmWorkspace, Segmented } from "../shared/frame";
import { useWorkspace } from "../shared/useWorkspace";
import { losVector, toMm, useDatasets, useDeleteDataset, useGrids, useInsarPermissions, usePoint, useProfile, type Dataset, type Grid, type LonLat, type Profile } from "./api";
import { ImportDialog } from "./ImportDialog";
import { useIT } from "./messages";
type Tool = "point" | "profile";

const fmt = (v: number, d = 1) => formatNumber(Number(v.toFixed(d)) || 0, { maximumFractionDigits: d });
const ll = (s: string | null): LonLat | null => {
  const p = s?.split(",").map(Number);
  return p && p.length === 2 && p.every(Number.isFinite) ? [p[0]!, p[1]!] : null;
};
const llText = (p: LonLat) => `${p[0].toFixed(5)},${p[1].toFixed(5)}`;

/** Colour limits: symmetric about zero for motion, the full cycle for phase, 0 to 1 for coherence. */
function scaleOf(d: Dataset): { lo: number; hi: number; kind: "diverging" | "cyclic" | "sequential" } {
  if (d.kind === "interferogram") return { lo: -Math.PI, hi: Math.PI, kind: "cyclic" };
  if (d.kind === "coherence") return { lo: 0, hi: 1, kind: "sequential" };
  const lim = Math.max(1e-6, ...d.epochs.flatMap((e) => [Math.abs(e.p02 ?? 0), Math.abs(e.p98 ?? 0)]));
  return { lo: -lim, hi: lim, kind: "diverging" };
}

const DIV: [number, number, number][] = [[33, 102, 172], [103, 169, 207], [247, 247, 247], [239, 138, 98], [178, 24, 43]];
const SEQ: [number, number, number][] = [[30, 30, 40], [80, 80, 110], [150, 150, 170], [220, 210, 150], [253, 231, 37]];
function ramp(stops: [number, number, number][], f: number): [number, number, number] {
  const x = Math.max(0, Math.min(1, f)) * (stops.length - 1);
  const i = Math.min(stops.length - 2, Math.floor(x));
  const a = stops[i]!, b = stops[i + 1]!, u = x - i;
  return [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u, a[2] + (b[2] - a[2]) * u];
}
function colour(v: number, s: ReturnType<typeof scaleOf>): [number, number, number] {
  if (s.kind === "cyclic") {
    const h = (((v - s.lo) / (s.hi - s.lo)) % 1 + 1) % 1;
    const c = (k: number) => 128 + 127 * Math.cos(2 * Math.PI * (h - k / 3));
    return [c(0), c(1), c(2)];
  }
  return ramp(s.kind === "diverging" ? DIV : SEQ, (v - s.lo) / (s.hi - s.lo));
}
const css = (c: [number, number, number]) => `rgb(${c.map(Math.round).join(" ")})`;

/** The grid as a picture (no data transparent), drawn in the browser. */
function useRaster(g: Grid | undefined, s: ReturnType<typeof scaleOf> | null): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!g || !s || typeof document === "undefined") return;
    const c = document.createElement("canvas");
    const ctx = typeof c.getContext === "function" ? c.getContext("2d") : null;
    if (!ctx) return;
    c.width = g.width;
    c.height = g.height;
    const img = ctx.createImageData(g.width, g.height);
    g.values.forEach((v, i) => {
      if (v === null) return;
      const [r, gg, b] = colour(v, s);
      img.data.set([r, gg, b, 235], i * 4);
    });
    ctx.putImageData(img, 0, 0);
    setUrl(c.toDataURL());
  }, [g, s]);
  return g ? url : null;
}

export function InsarPage() {
  const t = useIT();
  const ws = useWorkspace();
  const perms = useInsarPermissions();
  const can = perms.can("thermal.data.read");
  const sets = useDatasets(ws.volcano, can);
  const stations = useStations();
  const notify = useNotify();
  const del = useDeleteDataset();
  const [importing, setImporting] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [playing, setPlaying] = useState(false);
  const p = ws.params;
  const list = sets.data ?? [];
  const d = list.find((x) => x.id === p.get("dataset")) ?? list[0] ?? null;
  const n = d?.epochs.length ?? 0;
  const epoch = Math.min(n - 1, Math.max(0, p.get("epoch") === null ? n - 1 : Number(p.get("epoch")) || 0));
  const tool: Tool = p.get("tool") === "profile" ? "profile" : "point";
  const a = ll(p.get("a")), b = ll(p.get("b"));
  const station = stations.data?.stations.find((s) => s.code === p.get("station")) ?? null;
  const at: LonLat | null = station ? [station.lon, station.lat] : ll(p.get("at"));

  useEffect(() => {
    if (!playing || n < 2) return;
    const id = setInterval(() => ws.set({ epoch: String((epoch + 1) % n) }), 800);
    return () => clearInterval(id);
  }, [playing, epoch, n, ws]);

  const summitProfile = () => {
    if (!d || !stations.data) return;
    const lat = stations.data.volcano.lat;
    ws.set({ tool: "profile", a: llText([d.bbox[0], lat]), b: llText([d.bbox[2], lat]) });
  };
  const toolbar = d ? (
    <>
      <label className="flex min-w-0 flex-col gap-1.5">
        <span className="text-xs font-medium text-fg">{t("dataset")}</span>
        <Select width="auto" className="h-8" value={d.id} onChange={(e) => ws.set({ dataset: e.target.value, epoch: "" })} options={list.map((x) => ({ value: x.id, label: x.title || x.filename }))} />
      </label>
      <div className="flex min-w-0 flex-1 flex-col gap-1.5 sm:min-w-64">
        <span className="text-xs font-medium text-fg">{t("epoch")}: <span className="tabular-nums">{t("epochOf", { date: d.epochs[epoch]?.date ?? "—", n: epoch + 1, total: n })}</span></span>
        <div className="flex items-center gap-2">
          <Button size="sm" variant="ghost" aria-label={playing ? t("pause") : t("play")} onClick={() => setPlaying(!playing)} disabled={n < 2}>{playing ? <Pause aria-hidden className="size-4" /> : <Play aria-hidden className="size-4" />}</Button>
          <input type="range" min={0} max={Math.max(0, n - 1)} step={1} value={epoch} aria-label={t("epoch")} aria-valuetext={d.epochs[epoch]?.date} disabled={n < 2}
            onChange={(e) => { setPlaying(false); ws.set({ epoch: e.target.value }); }} className="h-8 min-w-32 flex-1 accent-[var(--c-accent)]" />
        </div>
      </div>
      <Segmented label={t("tool")} value={tool} options={[{ id: "point", label: t("toolPoint") }, { id: "profile", label: t("toolProfile") }]} onChange={(v) => ws.set({ tool: v === "point" ? "" : v })} />
      <Button size="sm" onClick={summitProfile}>{t("profileThroughSummit")}</Button>
      <label className="flex min-w-0 flex-col gap-1.5">
        <span className="text-xs font-medium text-fg">{t("atStation")}</span>
        <Select width="auto" className="h-8" value={station?.code ?? ""} onChange={(e) => ws.set({ station: e.target.value, at: "" })}
          options={[{ value: "", label: t("stationNone") }, ...(stations.data?.stations ?? []).filter((s) => s.role !== "reference").map((s) => ({ value: s.code, label: s.code }))]} />
      </label>
    </>
  ) : undefined;
  const actions = can ? (
    <>
      {perms.can("thermal.insar.import") && <Button size="sm" onClick={() => setImporting(true)}><Upload aria-hidden className="size-4" />{t("importDataset")}</Button>}
      {d && perms.can("thermal.insar.import") && <Button size="sm" variant="ghost" onClick={() => setConfirm(true)}><Trash2 aria-hidden className="size-4" />{t("deleteDataset")}</Button>}
    </>
  ) : undefined;

  const body = !can ? (
    perms.pending ? <Loading label={t("loading")} /> : <EmptyState icon={Lock} title={t("noAccessTitle")} description={t("noAccessBody")} headingLevel={2} />
  ) : sets.error ? (
    <ErrorState error={sets.error} onRetry={() => sets.refetch()} />
  ) : !sets.data || stations.isPending ? (
    <Loading label={t("loading")} />
  ) : !d ? (
    <EmptyState title={t("noDatasets")} description={t("noDatasetsBody")} headingLevel={2} />
  ) : (
    <InsarBody d={d} epoch={epoch} tool={tool} a={a} b={b} at={at} station={station} stations={stations.data?.stations ?? []}
      summit={stations.data ? [stations.data.volcano.lon, stations.data.volcano.lat] : null}
      onMapClick={(q) => {
        if (tool === "profile") ws.set(a && !b ? { b: llText(q) } : { a: llText(q), b: "" });
        else ws.set({ at: llText(q), station: "" });
      }} />
  );
  return (
    <DfmWorkspace title={t("insarTitle")} about={{ question: t("insarQuestion"), body: t("insarDescription") }} actions={actions} toolbar={toolbar} busy={sets.isFetching && !!sets.data}>
      {body}
      {importing && <ImportDialog volcano={ws.volcano} onClose={(id) => { setImporting(false); if (id) ws.set({ dataset: id, epoch: "" }); }} />}
      {d && (
        <ConfirmDialog open={confirm} title={t("deleteDataset")} description={t("deleteConfirm", { title: d.title || d.filename })} confirmLabel={t("deleteDataset")} cancelLabel={t("cancel")} busy={del.isPending} error={del.error ?? undefined}
          onCancel={() => setConfirm(false)} onConfirm={() => del.mutate(d.id, { onSuccess: () => { setConfirm(false); notify({ type: "success", header: t("deleted") }); ws.set({ dataset: "", epoch: "" }); } })} />
      )}
    </DfmWorkspace>
  );
}

function InsarBody({ d, epoch, tool, a, b, at, station, stations, summit, onMapClick }: {
  d: Dataset; epoch: number; tool: Tool; a: LonLat | null; b: LonLat | null; at: LonLat | null; station: Station | null; stations: Station[]; summit: LonLat | null; onMapClick: (p: LonLat) => void;
}) {
  const t = useIT();
  const grids = useGrids(d);
  const s = useMemo(() => scaleOf(d), [d]);
  const g = grids[epoch]?.data;
  const raster = useRaster(g, s);
  const profile = useProfile(d, a, b);
  const point = usePoint(d, at);
  const failed = grids.find((q) => q.error);
  return (
    <div className="grid gap-[var(--d-gap)] lg:h-full lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] lg:gap-0">
      <section aria-label={t("insarTitle")} className="min-w-0 rounded-xl border border-line bg-surface p-[min(0.75rem,var(--d-pad))] lg:min-h-0 lg:overflow-y-auto lg:rounded-none lg:border-0 lg:px-[min(1rem,var(--d-pad))] lg:py-[min(0.75rem,var(--d-pad))]">
        <p className="mb-2 text-xs text-fg-muted">
          <span className="font-medium text-fg">{d.title || d.filename}</span>
          {" · "}
          {t("meta", { kind: t(`kind_${d.kind}`), direction: t(`dir_${d.direction as "ascending"}`), epochs: d.epochs.length, w: d.width, h: d.height })}
        </p>
        {failed ? <ErrorState error={failed.error} onRetry={() => failed.refetch()} /> : (
          <><Legend d={d} s={s} />
          <InsarMap d={d} epoch={epoch} raster={raster} loading={!g} stations={stations} summit={summit} a={a} b={b} at={at} tool={tool} onClick={onMapClick} /></>
        )}
      </section>
      <aside aria-label={t("profileTitle")} className="flex min-w-0 flex-col gap-[var(--d-gap)] lg:min-h-0 lg:overflow-y-auto lg:border-s lg:border-line lg:bg-canvas lg:p-[min(0.75rem,var(--d-pad))]">
        <div className="rounded-xl border border-line bg-surface p-[min(0.75rem,var(--d-pad))]">
          <h2 className="mb-2 text-sm font-semibold text-fg">{t("profileTitle")}</h2>
          {!a || !b ? <p className="text-sm text-fg-muted">{t("profileHint")}</p> : profile.error ? <ErrorState error={profile.error} onRetry={() => profile.refetch()} /> : !profile.data ? <Loading label={t("loading")} /> : (
            <ProfileChart p={profile.data} epoch={epoch} />
          )}
        </div>
        <div className="rounded-xl border border-line bg-surface p-[min(0.75rem,var(--d-pad))]">
          <h2 className="mb-2 text-sm font-semibold text-fg">{t("pointTitle")}</h2>
          {!at ? <p className="text-sm text-fg-muted">{t("pointHint")}</p> : point.error ? <ErrorState error={point.error} onRetry={() => point.refetch()} /> : !point.data ? <Loading label={t("loading")} /> : !point.data.inside ? (
            <p className="text-sm text-fg-muted">{t("pointOutside")}</p>
          ) : (
            <PointChart d={d} pts={point.data.points} station={station} where={station ? station.code : t("atPoint", { lon: at[0].toFixed(4), lat: at[1].toFixed(4) })} epoch={epoch} />
          )}
        </div>
      </aside>
    </div>
  );
}

const MW = 800;

function InsarMap({ d, epoch, raster, loading, stations, summit, a, b, at, tool, onClick }: {
  d: Dataset; epoch: number; raster: string | null; loading: boolean; stations: Station[]; summit: LonLat | null; a: LonLat | null; b: LonLat | null; at: LonLat | null; tool: Tool; onClick: (p: LonLat) => void;
}) {
  const t = useIT();
  const [w, s, e, nn] = d.bbox;
  const cos = Math.cos((((s + nn) / 2) * Math.PI) / 180);
  const H = Math.max(200, Math.round((MW * (nn - s)) / Math.max(1e-9, (e - w) * cos)));
  const x = (lon: number) => ((lon - w) / (e - w)) * MW;
  const y = (lat: number) => ((nn - lat) / (nn - s)) * H;
  const inside = stations.filter((st) => st.lon >= w && st.lon <= e && st.lat >= s && st.lat <= nn);
  const ep = d.epochs[epoch];
  const label = t("mapLabel", { kind: t(`kind_${d.kind}`), title: d.title || d.filename, date: ep?.date ?? "—", lo: fmt(ep?.min ?? 0), hi: fmt(ep?.max ?? 0), unit: d.unit, n: inside.length });
  const click = (ev: MouseEvent<SVGSVGElement>) => {
    const r = ev.currentTarget.getBoundingClientRect();
    if (!r.width || !r.height) return;
    const fx = (ev.clientX - r.left) / r.width, fy = (ev.clientY - r.top) / r.height;
    onClick([w + fx * (e - w), nn - fy * (nn - s)]);
  };
  const u = MW / 640;
  // A profile often runs edge to edge: its end letters stay inside the map.
  const end = (p: LonLat, letter: string) => (
    <text x={Math.min(MW - 10 * u, Math.max(10 * u, x(p[0])))} y={Math.max(16 * u, y(p[1]) - 8 * u)} textAnchor="middle" fontSize={13 * u} fontWeight={700} fill="var(--c-fg)" stroke="var(--c-surface)" strokeWidth={3 * u} paintOrder="stroke">{letter}</text>
  );
  return (
    // On a wide screen the whole map fits the window's height, so the summit and every station show without scrolling.
    <div className="relative lg:max-w-(--fit)" style={{ "--fit": `max(20rem, calc((100dvh - 15.5rem) * ${(MW / H).toFixed(4)}))` } as CSSProperties}>
      <svg role="img" aria-label={label} viewBox={`0 0 ${MW} ${H}`} width="100%" className={`block rounded-lg bg-surface-2 ${tool === "profile" ? "cursor-crosshair" : "cursor-pointer"}`} onClick={click}>
        {raster && <image href={raster} x={0} y={0} width={MW} height={H} preserveAspectRatio="none" style={{ imageRendering: "pixelated" }} />}
        {loading && <text x={MW / 2} y={H / 2} textAnchor="middle" fontSize={14 * u} fill="var(--c-fg-muted)">{t("mapLoading")}</text>}
        {summit && summit[0] >= w && summit[0] <= e && summit[1] >= s && summit[1] <= nn && (
          <path d={`M${x(summit[0])},${y(summit[1]) - 10 * u} L${x(summit[0]) + 9 * u},${y(summit[1]) + 6 * u} L${x(summit[0]) - 9 * u},${y(summit[1]) + 6 * u} Z`} fill="var(--c-fg)" stroke="var(--c-surface)" strokeWidth={1.5 * u} />
        )}
        {a && b && (
          <g>
            <line x1={x(a[0])} y1={y(a[1])} x2={x(b[0])} y2={y(b[1])} stroke="var(--c-fg)" strokeWidth={2.5 * u} strokeDasharray={`${8 * u} ${4 * u}`} />
            {end(a, "A")}
            {end(b, "B")}
          </g>
        )}
        {a && !b && <circle cx={x(a[0])} cy={y(a[1])} r={5 * u} fill="var(--c-fg)" />}
        {inside.map((st) => (
          <g key={st.code}>
            <rect x={x(st.lon) - 5 * u} y={y(st.lat) - 5 * u} width={10 * u} height={10 * u} transform={`rotate(45 ${x(st.lon)} ${y(st.lat)})`} fill="var(--c-surface)" stroke="var(--c-fg)" strokeWidth={1.5 * u} />
            <text x={x(st.lon) + 9 * u} y={y(st.lat) + 4 * u} fontSize={12 * u} fontWeight={600} fill="var(--c-fg)" stroke="var(--c-surface)" strokeWidth={3 * u} paintOrder="stroke">{st.code}</text>
          </g>
        ))}
        {at && <circle cx={x(at[0])} cy={y(at[1])} r={7 * u} fill="none" stroke="var(--c-accent)" strokeWidth={2.5 * u} />}
      </svg>
    </div>
  );
}

function Legend({ d, s }: { d: Dataset; s: ReturnType<typeof scaleOf> }) {
  const t = useIT();
  const stops = Array.from({ length: 11 }, (_, i) => css(colour(s.lo + ((s.hi - s.lo) * i) / 10, s)));
  return (
    <div className="mb-2 flex flex-wrap items-center gap-x-[var(--d-gap-s)] gap-y-1 text-xs text-fg-muted">
      <span className="tabular-nums">{s.kind === "cyclic" ? "−π" : `${fmt(s.lo)} ${d.unit}`}</span>
      <span aria-hidden className="h-2.5 w-40 rounded-full" style={{ background: `linear-gradient(90deg, ${stops.join(", ")})` }} />
      <span className="tabular-nums">{s.kind === "cyclic" ? "π" : `${fmt(s.hi)} ${d.unit}`}</span>
      {s.kind === "diverging" && <span>{t("away")} ← → {t("toward")}</span>}
      {s.kind === "cyclic" && <span>{t("legendCyclic")}</span>}
      <span className="inline-flex items-center gap-1"><span aria-hidden className="size-2.5 rounded-sm border border-line bg-surface-2" />{t("nodata")}</span>
    </div>
  );
}

function niceTicks(lo: number, hi: number, n = 4): number[] {
  if (!(hi > lo)) return [lo];
  const raw = (hi - lo) / n;
  const p = Math.pow(10, Math.floor(Math.log10(raw)));
  const step = (raw / p < 1.5 ? 1 : raw / p < 3.5 ? 2 : raw / p < 7.5 ? 5 : 10) * p;
  const out: number[] = [];
  for (let v = Math.ceil(lo / step - 1e-6) * step; v <= hi + step * 1e-6; v += step) out.push(Math.round(v * 1e6) / 1e6);
  return out;
}

function Axes({ W, H, L, B, T, R, yt, y, xt, x, xl }: { W: number; H: number; L: number; B: number; T: number; R: number; yt: number[]; y: (v: number) => number; xt: { v: number; label: string }[]; x: (v: number) => number; xl?: string }) {
  return (
    <g>
      {yt.map((v) => (
        <g key={v}>
          <line x1={L} x2={W - R} y1={y(v)} y2={y(v)} stroke={v === 0 ? "var(--c-fg-subtle)" : "var(--c-line)"} />
          <text x={L - 5} y={y(v) + 4} textAnchor="end" fontSize={12} fill="var(--c-fg-muted)">{v}</text>
        </g>
      ))}
      {xt.map((v) => <text key={v.v} x={x(v.v)} y={H - B + 14} textAnchor="middle" fontSize={12} fill="var(--c-fg-muted)">{v.label}</text>)}
      {xl && <text x={W - R} y={T + 10} textAnchor="end" fontSize={12} fill="var(--c-fg-muted)">{xl}</text>}
    </g>
  );
}

function ProfileChart({ p, epoch }: { p: Profile; epoch: number }) {
  const t = useIT();
  const W = 420, H = 200, L = 40, R = 8, T = 8, B = 20;
  const km = p.distance_km[p.distance_km.length - 1] ?? 1;
  const all = p.values.flat().filter((v): v is number => v !== null);
  const lo0 = all.length ? Math.min(...all, 0) : -1, hi0 = all.length ? Math.max(...all, 0) : 1;
  const yt = niceTicks(lo0, hi0, 4);
  const lo = Math.min(lo0, yt[0] ?? lo0), hi = Math.max(hi0, yt[yt.length - 1] ?? hi0, lo + 1e-6);
  const x = (v: number) => L + (v / km) * (W - L - R);
  const y = (v: number) => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);
  const path = (vals: (number | null)[]) => {
    let d = "", pen = false;
    vals.forEach((v, i) => { if (v === null) { pen = false; return; } d += `${pen ? "L" : "M"}${x(p.distance_km[i]!).toFixed(1)},${y(v).toFixed(1)}`; pen = true; });
    return d;
  };
  const xt = niceTicks(0, km, 4).map((v) => ({ v, label: fmt(v, 1) }));
  return (
    <div>
      <svg role="img" aria-label={t("profileLabel", { km: fmt(km, 1), n: p.dates.length })} viewBox={`0 0 ${W} ${H}`} width="100%">
        <Axes W={W} H={H} L={L} B={B} T={T} R={R} yt={yt} y={y} xt={xt} x={x} xl={p.unit} />
        {p.values.map((vals, i) => i !== epoch && <path key={i} d={path(vals)} fill="none" stroke="var(--c-fg-subtle)" strokeWidth={1} strokeOpacity={0.3 + (0.5 * i) / Math.max(1, p.values.length)} />)}
        {p.values[epoch] && <path d={path(p.values[epoch]!)} fill="none" stroke="var(--c-accent)" strokeWidth={2.5} />}
        <text x={L + 2} y={H - B - 4} fontSize={12} fontWeight={700} fill="var(--c-fg)">A</text>
        <text x={W - R - 2} y={H - B - 4} textAnchor="end" fontSize={12} fontWeight={700} fill="var(--c-fg)">B</text>
      </svg>
      <p className="text-xs text-fg-muted">{t("distanceKm")} · {p.dates[epoch] ?? ""}</p>
    </div>
  );
}

function PointChart({ d, pts, station, where, epoch }: { d: Dataset; pts: { date: string; value: number | null }[]; station: Station | null; where: string; epoch: number }) {
  const t = useIT();
  const ws = useWorkspace();
  const first = pts[0]?.date, last = pts[pts.length - 1]?.date;
  const pad = 20 * 86_400_000;
  const win = first && last ? { from: new Date(Date.parse(first) - pad).toISOString().slice(0, 10) + "T00:00:00Z", to: new Date(Date.parse(last) + pad).toISOString().slice(0, 10) + "T00:00:00Z" } : ws.win;
  const mm = toMm(d.unit);
  const compare = station && mm !== null && d.kind === "displacement";
  const sol = useSolutions(compare ? station.code : null, win, ws.reference, []);
  const geo = d.heading_deg !== null && d.incidence_deg !== null ? losVector(d.heading_deg, d.incidence_deg) : null;
  const insar = pts.map((q) => ({ t: Date.parse(q.date), v: q.value === null || mm === null ? q.value : q.value * mm }));
  const gnss = useMemo(() => {
    const s = sol.data;
    if (!compare || !s || s.t.length === 0) return [];
    const proj = s.t.map((tm, i) => ({ t: Date.parse(tm), v: geo ? s.e[i]! * geo[0] + s.n[i]! * geo[1] + s.u[i]! * geo[2] : s.u[i]! }));
    const t0 = insar.find((q) => q.v !== null);
    if (!t0) return proj;
    const near = proj.reduce((best, q) => (Math.abs(q.t - t0.t) < Math.abs(best.t - t0.t) ? q : best), proj[0]!);
    return proj.map((q) => ({ t: q.t, v: q.v - near.v + t0.v! }));
  }, [sol.data, compare, geo, insar]);
  const W = 420, H = 200, L = 40, R = 8, T = 8, B = 20;
  const t0 = Date.parse(win.from), t1 = Date.parse(win.to);
  const vals = [...insar.map((q) => q.v), ...gnss.map((q) => q.v)].filter((v): v is number => v !== null);
  const lo0 = vals.length ? Math.min(...vals) : -1, hi0 = vals.length ? Math.max(...vals) : 1;
  const yt = niceTicks(lo0, hi0, 4);
  const lo = Math.min(lo0, yt[0] ?? lo0), hi = Math.max(hi0, yt[yt.length - 1] ?? hi0, lo + 1e-6);
  const x = (v: number) => L + ((v - t0) / (t1 - t0)) * (W - L - R);
  const y = (v: number) => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);
  const days = t1 - t0 <= 75 * 86_400_000;
  const dates = timeTicks(t0, t1, 5).map(({ t: v }, i, all) => {
    const year = !days && (i === 0 || new Date(v).getUTCFullYear() !== new Date(all[i - 1]!.t).getUTCFullYear());
    return { v, label: formatDateTime(v, { timeZone: "UTC", month: "short", ...(days ? { day: "numeric" } : {}), ...(year ? { year: "numeric" } : {}) }) };
  });
  const line = (q: { t: number; v: number | null }[]) => q.filter((z) => z.v !== null).map((z, i) => `${i ? "L" : "M"}${x(z.t).toFixed(1)},${y(z.v!).toFixed(1)}`).join("");
  const unit = mm !== null ? "mm" : d.unit;
  const label = t("pointLabel", { where, n: insar.filter((q) => q.v !== null).length, gnss: gnss.length ? t("pointGnss", { station: station!.code }) : "" });
  return (
    <div>
      <svg role="img" aria-label={label} viewBox={`0 0 ${W} ${H}`} width="100%">
        <Axes W={W} H={H} L={L} B={B} T={T} R={R} yt={yt} y={y} xt={dates} x={x} xl={unit} />
        {gnss.length > 0 && <path d={line(gnss)} fill="none" stroke="var(--c-fg-muted)" strokeWidth={1.2} />}
        <path d={line(insar)} fill="none" stroke="var(--c-accent)" strokeWidth={2} />
        {insar.map((q, i) => q.v !== null && <circle key={q.t} cx={x(q.t)} cy={y(q.v)} r={i === epoch ? 5 : 3} fill={i === epoch ? "var(--c-accent)" : "var(--c-surface)"} stroke="var(--c-accent)" strokeWidth={1.5} />)}
      </svg>
      <p className="flex flex-wrap gap-x-[var(--d-gap)] text-xs text-fg-muted">
        <span className="inline-flex items-center gap-1.5"><span aria-hidden className="h-0.5 w-4 bg-accent" />{t("keyInsar")}</span>
        {gnss.length > 0 && <span className="inline-flex items-center gap-1.5"><span aria-hidden className="h-0.5 w-4 bg-fg-muted" />{geo ? t("keyGnss", { station: station!.code }) : t("keyGnssUp", { station: station!.code })}</span>}
      </p>
      {gnss.length > 0 && <p className="mt-1 text-xs text-fg-muted">{geo ? t("losNote", { heading: fmt(d.heading_deg!, 0), incidence: fmt(d.incidence_deg!, 0) }) : t("upNote")}</p>}
    </div>
  );
}
