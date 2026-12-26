/**
 * What happened to the network and the volcano: equipment changes, earthquakes, maintenance, gaps. Every chart in
 * the app draws these, and the ones marked as offsets are estimated in every fit, so this list is shared state.
 */
import { useMemo, useState } from "react";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { displayZone, useNotify, zoneName } from "@openkaldera/app-sdk";
import { Badge, Button, Card, CardHeader, ConfirmDialog, EmptyState, ErrorState, Loading, Select, Table, Td, Th } from "@openkaldera/ui";
import { useDeleteEvent, useEvents } from "../api/client";
import { EVENT_KINDS, type DeformationEvent, type EventKind } from "../api/schemas";
import { timeTicks } from "../model/ticks";
import { day, dayTime } from "../shared/format";
import { DfmPage, ExportMenu, RangeControl, useDfmPermissions, useDT } from "../shared/frame";
import { downloadCsv } from "../shared/exportFigure";
import { useDfmNetwork } from "../shared/useNetwork";
import { ShowMore, usePaged } from "../shared/ShowMore";
import { useWorkspace } from "../shared/useWorkspace";
import { EventDialog } from "./EventDialog";
import { KIND_KEY } from "./kinds";

export function EventsPage() {
  const t = useDT();
  const ws = useWorkspace();
  const net = useDfmNetwork();
  const perms = useDfmPermissions();
  const q = useEvents();
  const del = useDeleteEvent();
  const notify = useNotify();
  const [editing, setEditing] = useState<DeformationEvent | "new" | null>(null);
  const [deleting, setDeleting] = useState<DeformationEvent | null>(null);
  const kind = (ws.params.get("kind") ?? "") as EventKind | "";
  const station = ws.params.get("station") ?? "";
  const start = Date.parse(ws.range.from);
  const end = Date.parse(ws.range.to);
  const canEdit = perms.can("deformation.annotations.update");

  const rows = useMemo(
    () =>
      (q.data ?? [])
        .filter((e) => Date.parse(e.at) >= start && Date.parse(e.at) <= end)
        .filter((e) => !kind || e.kind === kind)
        .filter((e) => !station || e.stations.length === 0 || e.stations.includes(station))
        .sort((a, b) => b.at.localeCompare(a.at)),
    [q.data, start, end, kind, station],
  );
  const codes = net.data?.stations.map((s) => s.code) ?? [];
  const paged = usePaged(rows);

  const toolbar = (
    <>
      <RangeControl />
      <label className="flex min-w-0 flex-col gap-1.5">
        <span className="text-xs font-medium text-fg">{t("eventKind")}</span>
        <Select width="auto" className="h-8" value={kind} options={[{ value: "", label: t("allKinds") }, ...EVENT_KINDS.map((k) => ({ value: k, label: t(KIND_KEY[k]) }))]} onChange={(e) => ws.set({ kind: e.target.value })} />
      </label>
      <label className="flex min-w-0 flex-col gap-1.5">
        <span className="text-xs font-medium text-fg">{t("colStation")}</span>
        <Select width="auto" className="h-8" value={station} options={[{ value: "", label: t("allStations") }, ...codes.map((c) => ({ value: c, label: c }))]} onChange={(e) => ws.set({ station: e.target.value })} />
      </label>
      <div className="ms-auto flex flex-wrap gap-2">
        {canEdit && (
          <Button size="sm" variant="primary" onClick={() => setEditing("new")}>
            <Plus aria-hidden className="size-4" />
            {t("addEvent")}
          </Button>
        )}
        <ExportMenu items={[{ label: t("exportEventsCsv"), disabled: !rows.length, run: () => downloadCsv("deformation-events.csv", [["at", "kind", "title", "stations", "offset", "notes", "created_by"], ...rows.map((e) => [e.at, e.kind, e.title, e.stations.join(" "), e.step ? 1 : 0, e.notes, e.created_by])]) }]} />
      </div>
    </>
  );

  return (
    <DfmPage title={t("eventsTitle")} description={t("eventsDescription")} toolbar={toolbar}>
      {q.isPending ? (
        <Loading label={t("loading")} />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : (
        <>
          <Card className="mb-[var(--d-gap-l)]">
            <CardHeader title={t("eventsTimeline")} description={t("eventsTimelineHint")} />
            <div className="p-[min(1rem,var(--d-pad))]">
              <Strip events={rows} start={start} end={end} />
            </div>
          </Card>
          <Card>
            <CardHeader title={t("eventsInWindow", { count: rows.length })} />
            {rows.length === 0 ? (
              <EmptyState title={t("noEvents")} description={t("noEventsHint")} />
            ) : (
              <div className="overflow-x-auto">
                <Table label={t("eventsTitle")}>
                  <thead>
                    <tr>
                      <Th>{t("colWhen", { zone: zoneName(displayZone()) })}</Th>
                      <Th>{t("eventKind")}</Th>
                      <Th>{t("eventTitle")}</Th>
                      <Th>{t("eventStations")}</Th>
                      <Th>{t("colOffset")}</Th>
                      <Th>{t("colBy")}</Th>
                      {canEdit && <Th><span className="sr-only">{t("colActions")}</span></Th>}
                    </tr>
                  </thead>
                  <tbody>
                    {paged.shown.map((e) => (
                      <tr key={e.id}>
                        <Td><span className="whitespace-nowrap">{dayTime(e.at)}</span></Td>
                        <Td><Badge tone={e.kind === "earthquake" || e.kind === "eruption" ? "warn" : e.kind === "data_gap" ? "bad" : "neutral"}>{t(KIND_KEY[e.kind])}</Badge></Td>
                        <Td>
                          <span className="font-medium text-fg">{e.title}</span>
                          {e.notes && <span className="block max-w-prose text-xs text-fg-muted">{e.notes}</span>}
                        </Td>
                        <Td>{e.stations.length ? e.stations.join(", ") : t("allStations")}</Td>
                        <Td>{e.step ? <Badge tone="info">{t("offsetYes")}</Badge> : <span className="text-fg-muted">{t("offsetNo")}</span>}</Td>
                        <Td><span className="text-xs text-fg-muted">{e.created_by}</span></Td>
                        {canEdit && (
                          <Td>
                            <span className="flex gap-1">
                              <Button size="sm" variant="ghost" iconOnly aria-label={t("editNamed", { title: e.title })} title={t("editNamed", { title: e.title })} onClick={() => setEditing(e)}>
                                <Pencil aria-hidden className="size-4" />
                              </Button>
                              <Button size="sm" variant="ghost" iconOnly aria-label={t("deleteNamed", { title: e.title })} title={t("deleteNamed", { title: e.title })} onClick={() => setDeleting(e)}>
                                <Trash2 aria-hidden className="size-4" />
                              </Button>
                            </span>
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
        </>
      )}
      {editing && net.data && <EventDialog open event={editing === "new" ? null : editing} onClose={() => setEditing(null)} stations={codes} />}
      <ConfirmDialog
        open={!!deleting}
        title={t("deleteEventTitle")}
        description={deleting ? t(deleting.step ? "deleteEventBodyStep" : "deleteEventBody", { title: deleting.title }) : undefined}
        confirmLabel={t("delete")}
        busy={del.isPending}
        error={del.error}
        onCancel={() => setDeleting(null)}
        onConfirm={() => deleting && del.mutate(deleting.id, { onSuccess: () => { notify({ type: "success", header: t("eventDeleted", { title: deleting.title }) }); setDeleting(null); } })}
      />
    </DfmPage>
  );
}

/** The window as a strip: each event a mark at its day, offsets taller, kinds named in the table below. */
function Strip({ events, start, end }: { events: DeformationEvent[]; start: number; end: number }) {
  const t = useDT();
  const W = 1000;
  const H = 64;
  const x = (tm: number) => 8 + ((tm - start) / (end - start)) * (W - 16);
  const ticks = timeTicks(start, end, 8);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="block h-auto w-full font-sans" role="img" aria-label={t("stripLabel", { count: events.length, from: day(start), to: day(end) })}>
      <line x1={8} x2={W - 8} y1={36} y2={36} stroke="var(--c-line)" strokeWidth={2} />
      {ticks.map((tk) => (
        <g key={tk.t}>
          <line x1={x(tk.t)} x2={x(tk.t)} y1={32} y2={40} stroke="var(--c-fg-subtle)" />
          {x(tk.t) > 50 && x(tk.t) < W - 50 && <text x={x(tk.t)} y={58} fontSize={12} textAnchor="middle" fill="var(--c-fg-muted)">{day(tk.t)}</text>}
        </g>
      ))}
      {events.map((e) => {
        const at = x(Date.parse(e.at));
        const color = e.kind === "earthquake" || e.kind === "eruption" ? "var(--c-warn)" : e.kind === "data_gap" ? "var(--c-bad)" : e.step ? "var(--c-fg)" : "var(--c-fg-muted)";
        return (
          <g key={e.id}>
            <line x1={at} x2={at} y1={e.step ? 6 : 18} y2={36} stroke={color} strokeWidth={2} />
            <circle cx={at} cy={e.step ? 6 : 18} r={5} fill={color} stroke="var(--c-surface)" strokeWidth={1.5}>
              <title>{`${dayTime(e.at)} · ${t(KIND_KEY[e.kind])} · ${e.title}`}</title>
            </circle>
          </g>
        );
      })}
    </svg>
  );
}
