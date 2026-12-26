/** One event: its waveform with picks, its measurements, and its history. */
import { useEffect, useMemo, useState } from "react";
import { Link, useParams } from "react-router";
import { History } from "lucide-react";
import { formatNumber, useDisplayZone, useLocale, useT } from "@openkaldera/app-sdk";
import { resourceName, shortLabel, toChannel, usePermissions, useStreams } from "@openkaldera/sdk";
import { WhoHasAccess } from "@openkaldera/registry";
import { Button, Card, CardHeader, EmptyState, ErrorState, linkButtonClass, Loading, PageHeader, StatTile, Table, Td, Th } from "@openkaldera/ui";
import { SeismogramView, zoneLabel, type Seismogram, type SeismoTrack } from "@openkaldera/wavecharts";
import { useQueryClient } from "@tanstack/react-query";
import { useRecordVolcano } from "@openkaldera/registry";
import { applyChange, MAIN, MAIN_FALLBACK, useCatalogueRights, restoreEvent, typeInfo, useEvent, useEventStream, useEventTypes, useRevisions, useVolcanoes, waveClient, eventQuakemlUrl } from "../api";
import { StatusPill, TypePill } from "./pills";
import { pickerMessages } from "../messages";
import { Magnitudes } from "./Magnitudes";
import { EventCameras } from "./EventCameras";
import { EventFiles } from "./EventFiles";
import { OriginCard } from "./OriginCard";
import { OriginHistory } from "./OriginHistory";
import { MagnitudeBasisNotice } from "./MagnitudeBasisNotice";
import { MomentTensorView } from "./momentTensor/MomentTensorView";
import { SourceMechanism } from "./SourceMechanism";
import { SuggestionCard } from "../picker/SuggestionCard";
import { QuakemlButton } from "./QuakemlButton";
import { CopyToDialog } from "../catalogues/CopyToDialog";
import { EventCatalogue, ProposeButton } from "../catalogues/EventCatalogue";
import { useCatalogueList } from "../catalogues/useCurrentCatalogue";
import { formatDuration, formatEnergy, formatMagnitude, localTime, noteProbabilities } from "../shared/util";
import { polarityOf } from "../picker/useCatalogueSync";

export function EventPage() {
  const t = useT(pickerMessages);
  const locale = useLocale();
  const { id = "" } = useParams();
  const qc = useQueryClient();
  const ev = useEvent(id);
  const revisions = useRevisions(id);
  const types = useEventTypes();
  const volcanoes = useVolcanoes();
  const streams = useStreams();
  const { list: catalogues } = useCatalogueList();
  const e = ev.data;
  const eventCatalogue = catalogues.find((c) => c.id === (e?.catalogue ?? MAIN)) ?? null;
  const rights = useCatalogueRights(eventCatalogue ?? { ...MAIN_FALLBACK, id: e?.catalogue ?? MAIN });
  const eventName = e ? e.name || resourceName("event", e.catalogue || MAIN, e.id) : undefined;
  const perms = usePermissions(eventName, ["events.events.review", "events.events.propose"]);
  useEventStream(e?.volcano ?? null, undefined, e?.catalogue ?? MAIN);
  useRecordVolcano(e?.volcano);
  const [copyOpen, setCopyOpen] = useState(false);
  const volcano = volcanoes.data?.find((v) => v.id === e?.volcano);
  const tz = useDisplayZone(volcano?.timezone);
  const [seis, setSeis] = useState<Seismogram | null>(null);
  const [restoring, setRestoring] = useState(false);

  // Tracks: the picked streams, else the volcano's magnitude streams, else the first arrival's station.
  const tracks: SeismoTrack[] = useMemo(() => {
    if (!e) return [];
    const all = (streams.data ?? []).map(toChannel);
    const sids = [...new Set([...e.picks.map((p) => p.sid), ...e.amplitudes.map((a) => a.sid), ...(volcano?.magnitude?.streams ?? []), e.first_station].filter(Boolean))];
    return sids
      .map((sid) => all.find((c) => c.sid === sid))
      .filter((c): c is NonNullable<typeof c> => !!c && c.kind === "waveform")
      .slice(0, 8)
      .map((c) => ({ id: c.sid, sid: c.sid, label: shortLabel(c), gain: c.gain ?? undefined, gainUnit: c.gain_unit ?? undefined }));
  }, [e, streams.data, volcano]);

  useEffect(() => {
    if (!seis || !e || tracks.length === 0) return;
    const start = Date.parse(e.time);
    const end = start + e.duration_s * 1000;
    const pad = Math.max(20_000, (end - start) * 0.5);
    seis.setTracks(tracks);
    seis.setFilter("bp:1:15");
    seis.setWindow(start - pad, end + pad);
    seis.setPickWindow({ start, end });
    seis.setPicks(e.picks.filter((p) => p.phase === "P" || p.phase === "S").map((p) => ({ id: `${p.sid}:${p.phase}`, trackId: p.sid, sid: p.sid, phase: p.phase as "P" | "S", time: Date.parse(p.time), polarity: polarityOf(p.polarity) })));
  }, [seis, e, tracks]);

  if (ev.isPending) return <Loading label={t("loading")} />;
  if (ev.isError) {
    const status = (ev.error as { status?: number }).status;
    return status === 404 ? <EmptyState headingLevel={1} title={t("notFound")} description={t("notFoundBody")} /> : <ErrorState error={ev.error} onRetry={() => ev.refetch()} />;
  }
  if (!e) return null;
  const info = typeInfo(types.data, e.type, locale);
  const probs = noteProbabilities(e.note);
  const labelOf = (sid: string) => {
    const c = (streams.data ?? []).find((x) => x.sid === sid);
    return c ? shortLabel(c) : sid.replace(/^FDSN:/, "");
  };

  return (
    <>
      <PageHeader
        title={t("detailTitle", { type: info.name, time: localTime(e.time, tz) })}
        description={[
          zoneLabel(tz),
          volcano?.display_name ?? e.volcano,
          e.evaluation_mode === "automatic" ? t("automatic") : t("manual"),
          e.method ? t("detectedBy", { method: e.method }) : null,
          t("version", { n: e.version }),
        ]
          .filter(Boolean)
          .join(" · ")}
        actions={
          <>
            <TypePill code={e.type} color={info.color} title={info.name} />
            <StatusPill status={e.evaluation_status} />
            {e.deleted_at && <span className="text-sm font-semibold text-bad">{t("deleted")}</span>}
            {e.deleted_at && (
              <Button
                loading={restoring}
                disabledReason={perms.reason("events.events.review")}
                onClick={async () => {
                  setRestoring(true);
                  try {
                    const r = await restoreEvent(e.id);
                    if (r) applyChange(qc, "restore", r);
                  } finally {
                    setRestoring(false);
                  }
                }}
              >
                {t("restore")}
              </Button>
            )}
            {!e.deleted_at && <Button variant="secondary" onClick={() => setCopyOpen(true)}>{t("copyToCatalogue")}</Button>}
            {!e.deleted_at && e.catalogue !== MAIN && <ProposeButton e={e} disabledReason={perms.reason("events.events.propose")} />}
            <QuakemlButton url={eventQuakemlUrl(e.id)} filename={`${e.volcano}-${e.time.slice(0, 19).replace(/[:]/g, "")}-${e.id.slice(0, 8)}.quakeml.xml`} variant="ghost" />
            {!e.deleted_at && (
              <Link to={`../..?event=${encodeURIComponent(e.id)}${e.catalogue === MAIN ? "" : `&catalogue=${encodeURIComponent(e.catalogue)}`}`} relative="path" className={linkButtonClass("primary")}>
                {t("openInPicker")}
              </Link>
            )}
          </>
        }
      />

      <EventCatalogue e={e} catalogue={eventCatalogue} rights={rights} names={new Map(catalogues.map((c) => [c.id, c.display_name || c.id]))} />
      <CopyToDialog open={copyOpen} onClose={() => setCopyOpen(false)} events={[e.id]} from={e.catalogue} />

      <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-4">
        <StatTile label={t("colDuration")} value={formatDuration(e.duration_s)} />
        <StatTile label={t("magnitude")} value={e.magnitude != null ? `${e.magnitude_type || "ML"} ${formatMagnitude(e.magnitude)}` : "–"} hint={e.magnitude_method || undefined} />
        <StatTile label={t("energy")} value={formatEnergy(e.energy_j)} hint={e.energy_method || undefined} />
        <StatTile label={t("firstStation")} value={e.first_station ? labelOf(e.first_station) : "–"} hint={e.picks.length ? `${e.picks.length} ${t("phases").toLowerCase()}` : undefined} />
      </div>

      <MagnitudeBasisNotice event={e} pickerLink={`../..?event=${encodeURIComponent(e.id)}${e.catalogue === MAIN ? "" : `&catalogue=${encodeURIComponent(e.catalogue)}`}&dock=magnitude`} />

      {(e.magnitudes.length > 1 || e.classification) && (
        <div className="mb-4 flex flex-col gap-3">
          <Magnitudes event={e} order={volcano?.magnitude?.order} />
          <div className="max-w-md empty:hidden">
            <SuggestionCard type={e.type} classification={e.classification} types={types.data ?? []} />
          </div>
        </div>
      )}

      {e.note && <p className="mb-4 rounded-lg border border-line bg-surface px-4 py-3 text-sm text-fg">{e.note}</p>}

      <Card className="mb-4">
        <CardHeader title={t("waveform")} description={t("panHint")} />
        {tracks.length === 0 ? (
          <EmptyState title={t("noStreams")} description={t("noStreamsBody")} />
        ) : (
          <SeismogramView
            client={waveClient()}
            timeZone={tz}
            label={t("seismogramLabel", { count: tracks.length })}
            className="outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
            style={{ height: Math.max(220, 60 + tracks.length * 70) }}
            onReady={setSeis}
          />
        )}
      </Card>

      <EventCameras event={e} timeZone={tz} title={`${info.name} ${localTime(e.time, tz)}`} />
      <EventFiles event={e} />

      <OriginCard origin={e.origin} timeZone={tz} labelOf={labelOf} />
      <OriginHistory event={e} timeZone={tz} canReview={perms.can("events.events.review")} reviewReason={perms.reason("events.events.review")} onChanged={(x) => applyChange(qc, "update", x)} />
      <SourceMechanism event={e} timeZone={tz} />
      {(e.origin || e.moment_tensors.length > 0 || e.moment_tensor) && !e.deleted_at && (
        <Card className="mb-4">
          <CardHeader title={t("mtTitle")} description={t("mtBody")} />
          <div className="px-4 pb-4">
            <MomentTensorView event={e} timeZone={tz} labelOf={labelOf} onChanged={(x) => applyChange(qc, "update", x)} />
          </div>
        </Card>
      )}

      <div className="grid items-start gap-4 xl:grid-cols-2">
        <Card>
          <CardHeader title={t("amplitudesTitle")} description={e.measured_at ? t("amplitudeMeasured", { method: e.amplitudes[0]?.method ?? "–" }) : undefined} />
          {e.amplitudes.length === 0 ? (
            <EmptyState title={t("noAmplitudes")} description={t("noAmplitudesBody")} />
          ) : (
            <div className="overflow-x-auto">
              <Table label={t("amplitudesTitle")}>
                <thead>
                  <tr>
                    <Th>{t("colStream")}</Th>
                    <Th align="right">{t("colValue")}</Th>
                    <Th>{t("colMethod")}</Th>
                  </tr>
                </thead>
                <tbody>
                  {e.amplitudes.map((a) => (
                    <tr key={`${a.sid}-${a.type}`}>
                      <Td>{labelOf(a.sid)}</Td>
                      <Td align="right"><span className="tabular-nums">{formatNumber(a.value, { maximumSignificantDigits: 4 })} {a.unit}</span></Td>
                      <Td><span className="text-xs text-fg-muted">{a.method}</span></Td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            </div>
          )}
        </Card>

        <Card>
          <CardHeader title={t("picksTitle")} />
          {e.picks.length === 0 ? (
            <EmptyState title={t("noPhases")} description="" />
          ) : (
            <div className="overflow-x-auto [&_td]:whitespace-nowrap">
              <Table label={t("picksTitle")}>
                <thead>
                  <tr>
                    <Th>{t("colPhase")}</Th>
                    <Th>{t("colStream")}</Th>
                    <Th>{t("colTime", { zone: zoneLabel(tz) })}</Th>
                    <Th>{t("colPickQuality")}</Th>
                    <Th>{t("colPickSource")}</Th>
                  </tr>
                </thead>
                <tbody>
                  {[...e.picks].sort((a, b) => Date.parse(a.time) - Date.parse(b.time)).map((p) => (
                    <tr key={`${p.sid}-${p.phase}`}>
                      <Td><span className="font-bold">{p.phase}</span></Td>
                      <Td>{labelOf(p.sid)}</Td>
                      <Td><span className="font-mono text-xs tabular-nums">{localTime(p.time, tz, true)}</span></Td>
                      <Td>
                        <span className="text-xs tabular-nums text-fg-muted">
                          {[
                            p.uncertainty_s != null ? t("pickUncertainty", { value: formatNumber(p.uncertainty_s, { maximumFractionDigits: 2 }) }) : null,
                            (p.probability ?? probs.get(`${p.sid.split("_")[1]}|${p.phase}`)) != null
                              ? t("pickProbability", { value: formatNumber((p.probability ?? probs.get(`${p.sid.split("_")[1]}|${p.phase}`))!, { maximumFractionDigits: 2 }) })
                              : null,
                          ]
                            .filter(Boolean)
                            .join(" · ") || "–"}
                        </span>
                      </Td>
                      <Td><span className="text-xs text-fg-muted">{p.mode === "automatic" ? t("automatic") : p.author || t("manual")}</span></Td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            </div>
          )}
        </Card>
      </div>

      <Card className="mt-4">
        <CardHeader title={t("history")} />
        {revisions.isPending ? (
          <Loading />
        ) : revisions.isError ? (
          <div className="p-4"><ErrorState error={revisions.error} /></div>
        ) : (
          <ol className="relative m-4 border-s border-line ps-5">
            {[...(revisions.data ?? [])].reverse().map((r) => (
              <li key={r.seq} className="mb-4 last:mb-0">
                <span aria-hidden className="absolute -start-[7px] mt-1 flex size-3.5 items-center justify-center rounded-full border border-line bg-surface">
                  <History className="size-2.5 text-fg-subtle" />
                </span>
                <div className="text-sm font-medium text-fg">
                  {t(`action_${r.action}` as "action_create")} · {t("version", { n: r.version })}
                </div>
                <div className="text-xs text-fg-muted">
                  {localTime(r.at, tz)} · {r.actor}
                </div>
              </li>
            ))}
          </ol>
        )}
      </Card>
      {eventName && (
        <div className="mt-4">
          <WhoHasAccess resource={eventName} />
        </div>
      )}
    </>
  );
}
