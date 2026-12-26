/**
 * Are the EDM lines shortening? Each line from its benchmark at a post to a reflector on the summit, its rate over
 * the window, and its measurements by campaign, including the field readings the service takes from the registry.
 */
import { useMemo, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { displayZone, useInputZone, useNotify, zoneLabel, zoneName } from "@openkaldera/app-sdk";
import { Badge, Button, Card, CardHeader, ConfirmDialog, EmptyState, ErrorState, Field, GeoMap, Input, ListFilter, Loading, Table, Td, textMatches, Th, type MapLink, type MapPoint } from "@openkaldera/ui";
import { useAddMeasurement, useDeleteMeasurement, useEdmLines, useEdmMeasurements } from "../api/client";
import type { EdmLine, EdmMeasurement } from "../api/schemas";
import { DOWN, UP, dayTime, plain, signed } from "../shared/format";
import { DfmPage, ExportMenu, RangeControl, useDfmPermissions, useDT } from "../shared/frame";
import { FormDialog } from "../shared/FormDialog";
import { downloadCsv, downloadPng, downloadSvg, figure } from "../shared/exportFigure";
import { TimePanels } from "../shared/TimePanels";
import { ShowMore, usePaged } from "../shared/ShowMore";
import { useWorkspace } from "../shared/useWorkspace";


export function SurveysPage() {
  const t = useDT();
  const ws = useWorkspace();
  const perms = useDfmPermissions();
  const lines = useEdmLines(ws.win);
  const list = lines.data?.lines ?? [];
  const line = list.find((l) => l.id === ws.params.get("line")) ?? list[0] ?? null;
  const meas = useEdmMeasurements(line?.id ?? null, ws.win);
  const [query, setQuery] = useState("");
  const [recording, setRecording] = useState(false);
  const [deleting, setDeleting] = useState<EdmMeasurement | null>(null);
  const del = useDeleteMeasurement();
  const notify = useNotify();
  const start = Date.parse(ws.range.from);
  const end = Date.parse(ws.range.to);

  const tableRows = useMemo(() => [...(meas.data ?? [])].reverse(), [meas.data]);
  const paged = usePaged(tableRows);

  const base = meas.data?.[0]?.distance_m ?? null;
  const panels = base === null ? [] : [
    {
      id: "d",
      label: t("lengthChange"),
      unit: t("unitMm"),
      series: [
        { id: "svc", label: t("edmService"), color: "var(--dfm-s1)", t: meas.data!.map((m) => Date.parse(m.measured_at)), y: meas.data!.map((m) => (m.distance_m - base) * 1000), sigma: meas.data!.map((m) => m.sigma_mm) },
      ],
    },
  ];

  const toolbar = (
    <>
      <RangeControl />
      <div className="ms-auto flex flex-wrap gap-2">
        {perms.can("deformation.surveys.record") && line && (
          <Button size="sm" variant="primary" onClick={() => setRecording(true)}>
            <Plus aria-hidden className="size-4" />
            {t("recordMeasurement")}
          </Button>
        )}
        <ExportMenu
          items={[
            { label: t("exportLinesCsv"), disabled: !list.length, run: () => downloadCsv("edm-lines.csv", [["line", "title", "benchmark", "reflector", "length_m", "change_mm", "rate_mm_per_day", "measurements", "last_measured_at"], ...list.map((l) => [l.id, l.title, l.benchmark.name, l.reflector.name, l.length_m, l.change_mm, l.rate_mm_per_day, l.measurements, l.last_measured_at])]) },
            { label: t("exportSeriesCsv"), disabled: !meas.data, run: () => meas.data && downloadCsv(`edm-${line?.id}.csv`, [["measured_at", "line", "distance_m", "sigma_mm", "temperature_c", "pressure_hpa", "campaign", "recorded_by", "source"], ...meas.data.map((m) => [m.measured_at, m.line_id, m.distance_m, m.sigma_mm, m.temperature_c, m.pressure_hpa, m.campaign, m.recorded_by, m.source])]) },
            { label: t("exportFigureSvg"), run: () => { const f = figure("edm"); if (f) downloadSvg(`edm-${line?.id}.svg`, f); } },
            { label: t("exportFigurePng"), run: () => { const f = figure("edm"); if (f) downloadPng(`edm-${line?.id}.png`, f); } },
          ]}
        />
      </div>
    </>
  );

  return (
    <DfmPage title={t("surveysTitle")} description={t("surveysDescription")} toolbar={toolbar}>
      {lines.isPending ? (
        <Loading label={t("loading")} />
      ) : lines.isError ? (
        <ErrorState error={lines.error} onRetry={() => lines.refetch()} />
      ) : list.length === 0 ? (
        <EmptyState title={t("noLines")} description={t("noLinesHint")} />
      ) : (
        <>
          <div className="grid items-start gap-[var(--d-gap-l)] xl:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
            <div className="grid gap-[var(--d-gap-l)]">
              <Card>
                <CardHeader title={t("linesMapTitle")} />
                <div className="p-[min(1rem,var(--d-pad))]">
                  <LinesMap lines={list} selected={line?.id ?? null} onSelect={(id) => ws.set({ line: id })} />
                </div>
              </Card>
              <Card>
                <CardHeader title={t("linesTitle")} description={t("linesHint")} actions={<ListFilter count={list.length} value={query} onChange={setQuery} className="w-36" />} />
                <ul className="max-h-[60dvh] divide-y divide-line overflow-y-auto">
                  {list.filter((l) => textMatches(query, `${l.title} ${l.benchmark.name} ${l.reflector.name}`)).map((l) => (
                    <li key={l.id}>
                      <button type="button" aria-pressed={line?.id === l.id} onClick={() => ws.set({ line: l.id })} className={`flex w-full flex-wrap items-center gap-x-[var(--d-gap)] gap-y-1 px-[min(1rem,var(--d-pad))] py-[min(0.75rem,var(--d-pad))] text-start focus-visible:outline-2 focus-visible:outline-accent ${line?.id === l.id ? "bg-accent-soft" : "hover:bg-surface-2"}`}>
                        <span className="min-w-40 flex-1">
                          <span className="block font-medium text-fg">{l.title}</span>
                          <span className="block text-xs text-fg-muted">{t("lineMeta", { length: plain(l.length_m / 1000, 3), count: l.measurements })}</span>
                        </span>
                        <RateBadge l={l} />
                      </button>
                    </li>
                  ))}
                </ul>
              </Card>
            </div>
            {line && (
              <Card>
                <CardHeader title={t("lineChartTitle", { line: line.title })} description={line.last_measured_at ? t("lineLast", { date: dayTime(line.last_measured_at), zone: zoneLabel(displayZone(), Date.parse(line.last_measured_at)) }) : undefined} />
                <div className="p-[min(1rem,var(--d-pad))]">
                  {meas.isError ? <ErrorState error={meas.error} onRetry={() => meas.refetch()} /> : !meas.data ? <Loading label={t("loading")} /> : meas.data.length === 0 ? <EmptyState title={t("noMeasurements")} description={t("noMeasurementsHint")} /> : (
                    <TimePanels title={t("lineChartTitle", { line: line.title })} figureId="edm" panels={panels} start={start} end={end} onZoom={ws.setSpan} panelHeight={240} />
                  )}
                </div>
                {meas.data && meas.data.length > 0 && (
                  <div className="max-h-96 overflow-auto border-t border-line">
                    <Table label={t("lineChartTitle", { line: line.title })}>
                      <thead>
                        <tr>
                          <Th>{t("colMeasured", { zone: zoneName(displayZone()) })}</Th>
                          <Th>{t("colDistance")}</Th>
                          <Th>{t("colSigma")}</Th>
                          <Th>{t("colConditions")}</Th>
                          <Th>{t("colCampaign")}</Th>
                          <Th>{t("colSource")}</Th>
                          {perms.can("deformation.surveys.record") && <Th><span className="sr-only">{t("colActions")}</span></Th>}
                        </tr>
                      </thead>
                      <tbody>
                        {paged.shown.map((m) => (
                          <tr key={m.id}>
                            <Td>{dayTime(m.measured_at)}</Td>
                            <Td><span className="tabular-nums">{plain(m.distance_m, 4)}</span></Td>
                            <Td><span className="tabular-nums">{plain(m.sigma_mm)}</span></Td>
                            <Td><span className="tabular-nums text-fg-muted">{m.temperature_c !== null ? t("conditions", { temp: plain(m.temperature_c), pressure: plain(m.pressure_hpa ?? 0, 0) }) : "—"}</span></Td>
                            <Td>{m.campaign}</Td>
                            <Td>{m.source === "registry" ? <Badge tone="info">{t("edmRegistry")}</Badge> : <Badge tone="neutral">{t("edmService")}</Badge>}</Td>
                            {perms.can("deformation.surveys.record") && (
                              <Td>
                                <Button size="sm" variant="ghost" iconOnly aria-label={t("deleteMeasurement", { date: dayTime(m.measured_at) })} title={t("deleteMeasurement", { date: dayTime(m.measured_at) })} onClick={() => setDeleting(m)}>
                                  <Trash2 aria-hidden className="size-4" />
                                </Button>
                              </Td>
                            )}
                          </tr>
                        ))}
                      </tbody>
                    </Table>
                    <ShowMore more={paged.more} onClick={paged.next} />
                  </div>
                )}
              </Card>
            )}
          </div>
        </>
      )}
      {recording && line && <RecordDialog line={line} onClose={() => setRecording(false)} />}
      <ConfirmDialog
        open={!!deleting}
        title={t("deleteMeasurementTitle")}
        description={deleting ? t("deleteMeasurementBody", { date: dayTime(deleting.measured_at), distance: plain(deleting.distance_m, 4) }) : undefined}
        confirmLabel={t("delete")}
        busy={del.isPending}
        error={del.error}
        onCancel={() => setDeleting(null)}
        onConfirm={() =>
          deleting && line &&
          del.mutate({ line: line.id, id: deleting.id }, { onSuccess: () => { setDeleting(null); notify({ type: "success", header: t("measurementDeleted") }); } })
        }
      />
    </DfmPage>
  );
}

function RateBadge({ l }: { l: EdmLine }) {
  const t = useDT();
  if (l.rate_mm_per_day === null) return <Badge tone="neutral">{t("rateUnknown")}</Badge>;
  const shortening = l.rate_mm_per_day < 0;
  return (
    <span className="inline-flex items-center gap-2 text-sm tabular-nums">
      <span aria-hidden className="inline-block size-2.5 rounded-full" style={{ background: shortening ? UP : DOWN }} />
      <span className="font-semibold text-fg">{t("ratePerDay", { value: signed(l.rate_mm_per_day, 2) })}</span>
      <span className="text-xs text-fg-muted">{shortening ? t("shortening") : t("lengthening")}</span>
    </span>
  );
}

function LinesMap({ lines, selected, onSelect }: { lines: EdmLine[]; selected: string | null; onSelect: (id: string) => void }) {
  const t = useDT();
  const points: MapPoint[] = [];
  const links: MapLink[] = [];
  const seen = new Set<string>();
  for (const l of lines) {
    if (!seen.has(l.benchmark.site_id)) points.push({ id: l.benchmark.site_id, name: l.benchmark.name, kind: "post", status: "facility", lon: l.benchmark.lon, lat: l.benchmark.lat });
    seen.add(l.benchmark.site_id);
    points.push({ id: `line:${l.id}`, name: l.reflector.name, kind: "station", status: "planned", lon: l.reflector.lon, lat: l.reflector.lat, detail: l.title });
    links.push({ id: l.id, fromId: l.benchmark.site_id, toId: `line:${l.id}`, kind: t("edmLink"), status: l.id === selected ? "ok" : undefined, detail: l.title });
  }
  return (
    <div data-figure-wrap="edm-map">
      <GeoMap label={t("linesMapTitle")} points={points} links={links} hiddenCount={0} selectedId={selected ? `line:${selected}` : null} onSelect={(id) => id.startsWith("line:") && onSelect(id.slice(5))} />
    </div>
  );
}

function RecordDialog({ line, onClose }: { line: EdmLine; onClose: () => void }) {
  const t = useDT();
  const notify = useNotify();
  const add = useAddMeasurement();
  const zone = useInputZone();
  const [at, setAt] = useState(() => zone.show(Date.now()));
  const [distance, setDistance] = useState("");
  const [sigma, setSigma] = useState("3");
  const [temp, setTemp] = useState("");
  const [pressure, setPressure] = useState("");
  const [campaign, setCampaign] = useState("");
  const [notes, setNotes] = useState("");
  const [touched, setTouched] = useState(false);
  const d = Number(distance.replace(",", "."));
  const distErr = touched && !(d > 0) ? t("errDistance") : null;
  const num = (v: string) => (v.trim() === "" ? null : Number(v.replace(",", ".")));
  const submit = () => {
    setTouched(true);
    if (!(d > 0) || !zone.iso(at)) return;
    add.mutate(
      { line: line.id, body: { measured_at: zone.iso(at), distance_m: d, sigma_mm: Number(sigma.replace(",", ".")) || 3, temperature_c: num(temp), pressure_hpa: num(pressure), campaign: campaign || undefined, notes } },
      { onSuccess: () => { notify({ type: "success", header: t("measurementAdded", { line: line.title }) }); onClose(); } },
    );
  };
  return (
    <FormDialog open title={t("recordMeasurement")} description={t("recordHelp", { line: line.title, length: plain(line.length_m, 3) })} submitLabel={t("record")} pending={add.isPending} error={add.error} onClose={onClose} onSubmit={submit}>
      <div className="grid gap-[var(--d-gap)] sm:grid-cols-2">
        <Field label={t("colMeasured", { zone: zone.name })}>
          <Input type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} />
        </Field>
        <Field label={t("distanceM")} error={distErr} hint={t("distanceHint")}>
          <Input inputMode="decimal" value={distance} onChange={(e) => setDistance(e.target.value)} invalid={!!distErr} />
        </Field>
        <Field label={t("sigmaMm")}>
          <Input inputMode="decimal" value={sigma} onChange={(e) => setSigma(e.target.value)} />
        </Field>
        <Field label={t("campaign")} hint={t("campaignHint")}>
          <Input value={campaign} onChange={(e) => setCampaign(e.target.value)} />
        </Field>
        <Field label={t("temperatureC")}>
          <Input inputMode="decimal" value={temp} onChange={(e) => setTemp(e.target.value)} />
        </Field>
        <Field label={t("pressureHpa")}>
          <Input inputMode="decimal" value={pressure} onChange={(e) => setPressure(e.target.value)} />
        </Field>
      </div>
      <Field label={t("eventNotes")}>
        <Input value={notes} onChange={(e) => setNotes(e.target.value)} />
      </Field>
    </FormDialog>
  );
}
