import { useState, type ChangeEvent } from "react";
import { formatDateTime, useNotify, useShell } from "@openkaldera/app-sdk";
import { Button, ErrorState, Field, Input, Loading, Select, Table, Td, Textarea, Th } from "@openkaldera/ui";
import { useCampaigns, useCreateTraverse, useImport, useInstruments } from "../api/client";
import { SPEED_SOURCES, type ImportResult } from "../api/schemas";
import { GasPage, useGasPermissions, useGT, useVolcano, type GT } from "../shared/frame";
import { num, Panel } from "../shared/ui";

const KINDS = ["flux", "multigas", "results", "traverse"] as const;
type Kind = (typeof KINDS)[number];

const EXAMPLES: Record<Kind, string> = {
  flux: "StartTime,Flux_[kg/s],FluxError_[kg/s],WindSpeed,WindDirection,PlumeHeight,PlumeCompleteness\n2026-11-20T01:15:00Z,14.2,3.1,6.5,252,1900,0.93",
  multigas: "time,window_s,so2_peak_ppm,co2_so2,h2s_so2,h2o_so2,r2_co2,r2_h2s,r2_h2o,flags\n2026-11-20T01:30:00Z,1800,8.4,4.6,0.31,62,0.91,0.84,0.77,",
  results: "code,lab,analysed_on,analyst,H2O,CO2,SO2,H2S,HCl,N2\nMRP-S-01,Lab name,2026-11-18,A. Analyst,93.1,4.9,1.2,0.4,0.2,0.2",
  traverse: "time,lon,lat,column_ppmm\n2026-11-20T02:00:00Z,100.380,-7.590,12\n2026-11-20T02:01:00Z,100.382,-7.585,140",
};

export function ImportPage() {
  const t = useGT();
  const { volcano } = useVolcano();
  const perms = useGasPermissions();
  const ins = useInstruments(volcano?.id ?? null);
  const camps = useCampaigns(volcano?.id ?? null);
  const [kind, setKind] = useState<Kind>("flux");
  const [target, setTarget] = useState("");
  const [csv, setCsv] = useState("");
  const [checked, setChecked] = useState<{ csv: string; target: string; result: ImportResult } | null>(null);
  const run = useImport();
  const notify = useNotify();
  const body = (() => {
    if (!perms.can("gas.data.import")) return <p className="text-sm text-fg-muted">{t("importNoRight")}</p>;
    if (ins.error || camps.error) return <ErrorState error={ins.error ?? camps.error} onRetry={() => { void ins.refetch(); void camps.refetch(); }} />;
    if (!ins.data || !camps.data || !volcano) return <Loading label={t("loading")} />;
    const targets = kind === "results" ? camps.data.map((c) => ({ value: c.id, label: c.title }))
      : kind === "traverse" ? [{ value: "", label: t("noInstrument") }, ...ins.data.filter((i) => i.kind === "mobile_doas").map((i) => ({ value: i.id, label: i.display_name }))]
      : ins.data.filter((i) => i.kind === (kind === "flux" ? "scanning_doas" : "multigas")).map((i) => ({ value: i.id, label: i.display_name }));
    const tgt = targets.some((x) => x.value === target) ? target : (targets[0]?.value ?? "");
    const fresh = checked && checked.csv === csv && checked.target === tgt ? checked.result : null;
    const req = (dry_run: boolean) => ({ kind, csv, dry_run, ...(kind === "results" ? { campaign_id: tgt } : { instrument_id: tgt }) });
    const file = async (e: ChangeEvent<HTMLInputElement>) => { const f = e.target.files?.[0]; if (f) setCsv(await f.text()); };
    const check = () => run.mutate(req(true), { onSuccess: (r) => setChecked({ csv, target: tgt, result: r }) });
    const commit = () => run.mutate(req(false), { onSuccess: (r) => { notify({ type: "success", header: t("imported", { n: r.written }) }); setChecked(null); setCsv(""); } });
    return (
      <div className="flex flex-col gap-6">
        <Panel id="gs-import" title={t("importWhat")}>
          <div className="flex flex-col gap-4">
            <fieldset>
              <legend className="mb-2 text-sm font-medium text-fg">{t("importKind")}</legend>
              <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
                {KINDS.map((k) => (
                  <label key={k} className={`flex cursor-pointer flex-col gap-1 rounded-lg border p-3 ${kind === k ? "border-accent bg-accent-soft" : "border-line bg-surface"}`}>
                    <span className="flex items-center gap-2 text-sm font-semibold text-fg">
                      <input type="radio" name="gs-kind" value={k} checked={kind === k} onChange={() => { setKind(k); setChecked(null); run.reset(); }} className="accent-[var(--c-accent)]" />
                      {t(`ik_${k}`)}
                    </span>
                    <span className="text-xs text-fg-muted">{t(`ik_${k}_hint`)}</span>
                  </label>
                ))}
              </div>
            </fieldset>
            {targets.length === 0 ? <p className="text-sm text-fg-muted">{kind === "results" ? t("importNoCampaign") : t("importNoInstrument")}</p> : (
              <Field label={kind === "results" ? t("campaign") : t("instrument")}>
                <Select value={tgt} onChange={(e) => { setTarget(e.target.value); setChecked(null); }} options={targets} />
              </Field>
            )}
            <Field label={t("csvFile")} hint={t("csvFileHint")}><Input type="file" accept=".csv,.txt,text/csv" onChange={(e) => void file(e)} /></Field>
            <Field label={t("csvText")} hint={t("csvTextHint")}>
              <Textarea value={csv} onChange={(e) => setCsv(e.target.value)} rows={8} spellCheck={false} className="font-mono text-xs" placeholder={EXAMPLES[kind]} />
            </Field>
            <details className="text-sm">
              <summary className="cursor-pointer text-link">{t("csvExample")}</summary>
              <pre className="mt-2 overflow-x-auto rounded-md bg-surface-2 p-3 text-xs text-fg">{EXAMPLES[kind]}</pre>
              <p className="mt-1 text-xs text-fg-muted">{t(`ik_${kind}_cols`)}</p>
            </details>
          </div>
        </Panel>
        {kind === "traverse" ? <TraverseImport csv={csv} volcano={volcano.id} instrument={tgt} /> : (
          <Panel id="gs-check" title={t("importCheck")} actions={
            <div className="flex gap-2">
              <Button onClick={check} loading={run.isPending && run.variables?.dry_run} disabled={!csv.trim() || !tgt}>{t("dryRun")}</Button>
              <Button variant="primary" onClick={commit} loading={run.isPending && !run.variables?.dry_run} disabled={!fresh || fresh.errors.length > 0 || fresh.valid === 0}>{t("commitImport")}</Button>
            </div>
          }>
            {run.error ? <p role="alert" className="mb-3 rounded-md bg-bad-soft px-3 py-2 text-sm text-bad">{run.error.message}</p> : null}
            {fresh ? <Preview r={fresh} kind={kind} /> : <p className="text-sm text-fg-muted">{t("dryRunFirst")}</p>}
          </Panel>
        )}
      </div>
    );
  })();
  return <GasPage title={t("importTitle")} description={t("importDescription")}>{body}</GasPage>;
}

function Preview({ r, kind }: { r: ImportResult; kind: Kind }) {
  const t = useGT();
  const cols = previewCols(t, kind);
  return (
    <div className="flex flex-col gap-3" aria-live="polite">
      <p className={`text-sm ${r.errors.length ? "text-bad" : "text-fg"}`}>{t("dryRunSummary", { rows: r.rows, valid: r.valid, bad: r.errors.length })}</p>
      {r.unknown_columns.length > 0 && <p className="text-xs text-fg-muted">{t("unknownColumns", { list: r.unknown_columns.join(", ") })}</p>}
      {r.errors.length > 0 && (
        <ul className="max-h-48 overflow-auto rounded-md bg-bad-soft px-3 py-2 text-sm text-bad">
          {r.errors.map((e) => <li key={`${e.line}-${e.message}`}>{t("rowError", { line: e.line, message: e.message })}</li>)}
        </ul>
      )}
      {r.preview.length > 0 && (
        <div className="overflow-x-auto">
          <Table label={t("previewLabel")}>
            <thead><tr>{cols.map((c) => <Th key={c.key} align={c.right ? "right" : "left"}>{c.label}</Th>)}</tr></thead>
            <tbody>
              {r.preview.map((row, i) => (
                <tr key={i} className="border-t border-line">{cols.map((c) => <Td key={c.key} align={c.right ? "right" : "left"}>{c.show(row)}</Td>)}</tr>
              ))}
            </tbody>
          </Table>
        </div>
      )}
    </div>
  );
}

type Col = { key: string; label: string; right?: boolean; show: (r: Record<string, unknown>) => string };
const when = (v: unknown) => (typeof v === "string" ? formatDateTime(v, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }) : "—");
const n = (v: unknown, d = 0) => (typeof v === "number" ? num(v, d) : "—");

function previewCols(t: GT, kind: Kind): Col[] {
  switch (kind) {
    case "flux":
      return [
        { key: "at", label: t("time"), show: (r) => when(r.started_at) },
        { key: "flux", label: t("fluxTd"), right: true, show: (r) => `${n(r.flux_t_d)} ± ${n(r.flux_err_t_d)}` },
        { key: "speed", label: t("plumeSpeed"), right: true, show: (r) => `${n(r.plume_speed_ms, 1)} m/s` },
        { key: "q", label: t("quality"), show: (r) => (typeof r.quality === "string" ? t(`q_${r.quality}` as "q_good") : "—") },
      ];
    case "multigas":
      return [
        { key: "at", label: t("time"), show: (r) => when(r.at) },
        { key: "so2", label: t("so2Peak"), right: true, show: (r) => `${n(r.so2_peak_ppm, 1)} ppm` },
        { key: "co2", label: "CO₂/SO₂", right: true, show: (r) => n(r.co2_so2, 2) },
        { key: "h2s", label: "H₂S/SO₂", right: true, show: (r) => n(r.h2s_so2, 2) },
        { key: "q", label: t("quality"), show: (r) => (typeof r.quality === "string" ? t(`q_${r.quality}` as "q_good") : "—") },
      ];
    default:
      return [
        { key: "code", label: t("code"), show: (r) => String(r.code ?? "") },
        { key: "lab", label: t("lab"), show: (r) => String((r.results as { lab?: string } | null)?.lab ?? "") },
        { key: "total", label: t("total"), right: true, show: (r) => `${n((r.results as { total?: number } | null)?.total, 2)} mol%` },
        { key: "co2", label: "CO₂/SO₂", right: true, show: (r) => n((r.ratios as Record<string, number> | undefined)?.co2_so2, 2) },
      ];
  }
}

type Parsed = { points: { lon: number; lat: number; column_ppmm: number }[]; from: string | null; to: string | null; error: string | null };

/** A traverse file: one position and column per row, with the time when the logger wrote one. */
export function parseTraverse(t: GT, csv: string): Parsed {
  const lines = csv.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
  if (lines.length < 2) return { points: [], from: null, to: null, error: null };
  const sep = [",", ";", "\t"].sort((a, b) => lines[0]!.split(b).length - lines[0]!.split(a).length)[0]!;
  const head = lines[0]!.split(sep).map((h) => h.trim().toLowerCase());
  const col = (...names: string[]) => head.findIndex((h) => names.includes(h));
  const iLon = col("lon", "longitude"), iLat = col("lat", "latitude"), iCol = col("column_ppmm", "column", "so2_ppmm", "ppmm"), iT = col("time", "at", "datetime");
  if (iLon < 0 || iLat < 0 || iCol < 0) return { points: [], from: null, to: null, error: t("traverseColumns") };
  const points: Parsed["points"] = [];
  const times: string[] = [];
  for (let i = 1; i < lines.length; i++) {
    const c = lines[i]!.split(sep);
    const lon = Number(c[iLon]), lat = Number(c[iLat]), v = Number(c[iCol]);
    if (![lon, lat, v].every(Number.isFinite)) return { points: [], from: null, to: null, error: t("traverseBadRow", { line: i + 1 }) };
    points.push({ lon, lat, column_ppmm: v });
    if (iT >= 0 && c[iT] && !Number.isNaN(Date.parse(c[iT]!))) times.push(new Date(c[iT]!).toISOString());
  }
  times.sort();
  return { points, from: times[0] ?? null, to: times[times.length - 1] ?? null, error: null };
}

function TraverseImport({ csv, volcano, instrument }: { csv: string; volcano: string; instrument: string }) {
  const t = useGT();
  const notify = useNotify();
  const shell = useShell();
  const m = useCreateTraverse();
  const p = parseTraverse(t, csv);
  const [speed, setSpeed] = useState("");
  const [dir, setDir] = useState("");
  const [source, setSource] = useState<string>("wind_model");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [notes, setNotes] = useState("");
  const start = from ? new Date(`${from}:00Z`).toISOString() : p.from;
  const end = to ? new Date(`${to}:00Z`).toISOString() : p.to;
  const ready = p.points.length >= 5 && Number(speed) > 0 && dir !== "" && !!start && !!end;
  const submit = () =>
    m.mutate({ volcano_id: volcano, instrument_id: instrument || undefined, started_at: start, ended_at: end, plume_speed_ms: Number(speed), plume_direction_deg: Number(dir), speed_source: source, points: p.points, notes }, {
      onSuccess: (x) => { notify({ type: "success", header: t("traverseSaved", { flux: num(x.flux_t_d) }) }); shell.navigate(`/gas/doas?tab=traverses&traverse=${x.id}&volcano=${volcano}`); },
    });
  return (
    <Panel id="gs-check" title={t("traverseDetails")} actions={<Button variant="primary" onClick={submit} loading={m.isPending} disabled={!ready}>{t("saveTraverse")}</Button>}>
      <div className="flex flex-col gap-4">
        <p className={`text-sm ${p.error ? "text-bad" : "text-fg-muted"}`} aria-live="polite">{p.error ?? t("traversePoints", { n: p.points.length })}</p>
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label={t("plumeSpeedMs")}><Input type="number" inputMode="decimal" step="any" min={0.1} value={speed} onChange={(e) => setSpeed(e.target.value)} /></Field>
          <Field label={t("plumeDirection")} hint={t("plumeDirectionHint")}><Input type="number" min={0} max={360} value={dir} onChange={(e) => setDir(e.target.value)} /></Field>
          <Field label={t("speedSource")}><Select value={source} onChange={(e) => setSource(e.target.value)} options={SPEED_SOURCES.map((s) => ({ value: s, label: t(`ss_${s}`) }))} /></Field>
          <Field label={t("startedAt")} hint={p.from ? t("fromFile") : t("utc")}><Input type="datetime-local" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
          <Field label={t("endedAt")} hint={p.to ? t("fromFile") : t("utc")}><Input type="datetime-local" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
          <Field label={t("notes")}><Input value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
        </div>
        {m.error ? <p role="alert" className="rounded-md bg-bad-soft px-3 py-2 text-sm text-bad">{m.error.message}</p> : null}
      </div>
    </Panel>
  );
}
