import { useDisplayZone } from "@openkaldera/app-sdk";
/** One screen for an eruption: what is happening, what needs someone, the evidence, and what has been done. */
import { useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import { useHealth, resourceName, stationStates, usePermissions, usePlatformPermissions, useSeries, useStreams } from "@openkaldera/sdk";
import { useChosenVolcano, useNetwork, VolcanoMissing } from "@openkaldera/registry";
import { ALERT_LEVELS } from "@openkaldera/registry/volcanoes";
import { EmptyState, ErrorState, FieldError, Loading, useNow, usePageTitle, useSmallScreen } from "@openkaldera/ui";
import * as api from "./api";
import { Camera } from "./Camera";
import { Happened } from "./Happened";
import type { MsgKey } from "./messages";
import { concerns, happenings, HOUR, isRsam, isVertical, listStart, namesFrom, needs, pick, plumes, stationsOf, WINDOW } from "./model";
import { Needs } from "./Needs";
import { RecordDialog, type DialogState } from "./RecordDialog";
import { missingParts, useClock, useET } from "./shared";
import { Shaking } from "./Shaking";
import { Proposal, Situation, type Rights } from "./Situation";
import { SixHours, type Mark } from "./SixHours";
import { StationMap } from "./StationMap";
import { Trust } from "./Trust";

const NO_RIGHTS: Rights = { declare: false, note: false, level: false, notice: false, broadcast: false, acknowledge: false };
const MAIN = resourceName("catalogue", "main");

export function EruptionPage() {
  const t = useET();
  usePageTitle(t("navPage"));
  const net = useNetwork();
  const { volcano, missing } = useChosenVolcano(net.data?.volcanoes);
  if (net.isPending) return <Loading label={t("loading")} />;
  if (net.isError && !net.data) return <ErrorState error={net.error} onRetry={() => net.refetch()} />;
  if (missing) return <VolcanoMissing volcano={missing} app={t("appName")} headingLevel={1} />;
  if (!volcano) return <EmptyState title={t("noVolcano")} description={t("noVolcanoBody")} />;
  return <Board key={volcano.id} id={volcano.id} name={volcano.display_name || volcano.id} />;
}

function Board({ id, name }: { id: string; name: string }) {
  const t = useET();
  const now = useNow();
  const minute = Math.floor(now / 60_000) * 60_000;
  const small = useSmallScreen();
  const [params, setParams] = useSearchParams();
  const wall = params.get("wall") === "1";
  const net = useNetwork();
  const own = api.useZone(id);
  const tz = useDisplayZone(own);
  const clock = useClock(tz, now);
  api.useLiveRecord(id);

  const main = usePermissions(MAIN, ["events.eruptions.declare", "events.eruptions.note", "events.assessments.write"]);
  const platform = usePlatformPermissions(["alarms.alarms.respond", "aviation.notices.create", "broadcast.messages.create"]);
  // A screen in a room is open to anyone who walks past, so it only shows.
  const rights: Rights = wall ? NO_RIGHTS : {
    declare: main.can("events.eruptions.declare"),
    note: main.can("events.eruptions.note"),
    level: main.can("events.assessments.write"),
    notice: platform.can("aviation.notices.create"),
    broadcast: platform.can("broadcast.messages.create"),
    acknowledge: platform.can("alarms.alarms.respond"),
  };

  const record = api.useEruptions(id);
  const current = record.data?.current ?? null;
  const since = listStart(now, current);
  const sinceIso = new Date(since).toISOString();
  const notes = api.useNotes(id, sinceIso);
  const levels = api.useLevels(id);
  const report = api.useLastReport(id);
  const allAlarms = api.useAlarms(id);
  const aviation = api.useAviation(id);
  const notices = api.useNotices(id, sinceIso);
  const observations = api.useObservations(id, sinceIso);
  const broadcasts = api.useBroadcasts(id);
  const entries = api.useEntries(id, sinceIso);
  const rota = api.useRota(id);

  const from = minute - WINDOW;
  const hourFrom = Math.floor(from / HOUR) * HOUR;
  const quakes = api.useSeismicity(id, new Date(hourFrom).toISOString(), new Date(minute + 60_000).toISOString());

  const health = useHealth();
  const streams = useStreams();
  const doc = net.data;
  const healthKnown = !!health.data;
  const stations = useMemo(() => stationsOf(doc, id, health.data ? stationStates(health.data, now) : null), [doc, id, health.data, now]);
  const sites = useMemo(() => (doc ? new Set(doc.sites.filter((s) => s.monitors.includes(id)).map((s) => s.id)) : null), [doc, id]);
  const proposals = record.data?.proposals ?? [];
  const strips = pick(stations, streams.data ?? [], isVertical, healthKnown, wall && !proposals.length ? 3 : 2);
  const rsam = pick(stations, streams.data ?? [], isRsam, healthKnown, 1)[0];
  const series = useSeries(rsam ? { sid: rsam.stream.sid, start: new Date(from).toISOString(), end: new Date(minute).toISOString(), maxPoints: 360 } : null);

  const placement = doc?.volcanoes.find((v) => v.id === id)?.placement;
  const summitM = placement?.elevation_m ?? null;
  const nameOf = useMemo(() => namesFrom(rota.data), [rota.data]);
  const alarms = useMemo(() => (allAlarms.data?.alarms ?? []).filter((a) => concerns(a, id, doc)), [allAlarms.data, id, doc]);
  const plume = useMemo(() => plumes(observations.data?.observations ?? [], entries.data?.entries ?? [], summitM), [observations.data, entries.data, summitM]);
  const items = useMemo(
    () =>
      happenings(t, {
        record: record.data, notes: notes.data?.notes, levels: levels.data, alarms, notices: notices.data?.notices,
        observations: observations.data?.observations, broadcasts: broadcasts.data?.broadcasts, entries: entries.data?.entries,
      }, since, nameOf, summitM),
    [t, record.data, notes.data, levels.data, alarms, notices.data, observations.data, broadcasts.data, entries.data, since, nameOf, summitM],
  );
  const colour = aviation.data?.volcanoes.find((v) => v.volcano === id);
  const need = needs({ alarms, aviation: colour, current, lastReview: report.data ? (report.data.assessments[0]?.published_at ?? null) : undefined });

  const marks: Mark[] = [];
  if (current) marks.push({ at: Date.parse(current.began_at), label: t("markBegan", { time: clock(current.began_at) }), tone: "bad", dashed: false });
  for (const e of record.data?.eruptions ?? [])
    if (e.status === "declared" && e.ended_at) {
      marks.push({ at: Date.parse(e.began_at), label: t("markBegan", { time: clock(e.began_at) }), tone: "bad", dashed: false });
      marks.push({ at: Date.parse(e.ended_at), label: t("markEnded", { time: clock(e.ended_at) }), tone: "bad", dashed: true });
    }
  for (const l of levels.data?.history ?? []) marks.push({ at: Date.parse(l.at), label: t("markLevel", { numeral: ALERT_LEVELS[l.level].numeral, time: clock(l.at) }), tone: "warn", dashed: true });

  // Only the room view asks for the whole screen, so leaving it gives the screen back.
  useEffect(() => {
    if (!wall && document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
  }, [wall]);
  const showWall = () => {
    void document.documentElement.requestFullscreen?.().catch(() => undefined);
    setParams((p) => { p.set("wall", "1"); return p; });
  };

  const [dialog, setDialog] = useState<DialogState | null>(null);
  const dismiss = api.useChangeRecord(id);
  const noteInput = useRef<HTMLInputElement>(null);
  const write = () => {
    noteInput.current?.scrollIntoView({ block: "center" });
    noteInput.current?.focus({ preventScroll: true });
  };
  const P = api.partOf;

  const happened = (
    <Happened
      items={items} since={since} volcano={id} canNote={rights.note} clock={clock} inputRef={noteInput}
      missing={missingParts(t, [
        ["part_record", P(record)], ["part_notes", P(notes)], ["part_entries", P(entries)], ["part_levels", P(levels)], ["part_alarms", P(allAlarms)],
        ["part_notices", P(notices)], ["part_observations", P(observations)], ["part_broadcasts", P(broadcasts)],
      ])}
    />
  );
  const sixHours = (
    <SixHours
      from={from} to={minute} marks={marks} clock={clock}
      rsam={{ station: rsam?.station.code ?? null, series: series.data, state: streams.isError ? P(streams) : rsam ? P(series) : streams.isPending || net.isPending ? "loading" : "ok" }}
      quakes={{ data: quakes.data, state: P(quakes) }}
      plume={{ points: plume, state: plumeState(P(observations), P(entries)) }}
    />
  );
  const camera = <Camera sites={sites} stations={stations} clock={clock} />;
  return (
    <div data-density="compact" className={`flex flex-col gap-3 ${wall ? "clear-both h-[calc(100dvh/1.2-2rem-28px)]" : "lg:h-[calc(100dvh-3rem)] lg:p-3"}`}>
      <Situation
        name={name} volcano={id} tz={own} now={now} record={record.data} recordState={P(record)} levels={levels.data} levelState={P(levels)}
        aviation={colour} plume={plume.filter((p) => Date.parse(p.at) >= from).at(-1)} rights={rights} clock={clock} onDialog={setDialog} onWrite={write} onWall={wall ? undefined : showWall}
      />
      {proposals[0] && (
        <Proposal
          alert={proposals[0]} actions={!wall} more={proposals.length - 1} canDeclare={rights.declare} busy={dismiss.isPending} clock={clock} volcano={id}
          onDeclare={() => setDialog({ mode: "declare", alert: proposals[0] })}
          onDismiss={() => dismiss.mutate({ do: "dismiss", alertId: proposals[0]!.id })}
        />
      )}
      {dismiss.error && <FieldError id="dismiss-error">{dismiss.error.message}</FieldError>}
      <Needs
        items={need.items} moreAlarms={need.moreAlarms} volcano={id} rights={rights} now={now} clock={clock}
        missing={missingParts(t, [["part_alarms", P(allAlarms)], ["part_aviation", P(aviation)], ...(current ? [["part_report", P(report)] as [MsgKey, api.PartState]] : [])])}
      />
      {small ? (
        <>
          {camera}
          {sixHours}
          {happened}
        </>
      ) : (
        // The log is taken out of the flow: it scrolls inside, and never makes its column longer than the others.
        <div className="grid shrink-0 gap-3 md:grid-cols-2 lg:min-h-[36rem] lg:flex-1 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)_minmax(0,1fr)]">
          <div className="flex min-w-0 flex-col gap-3 max-lg:order-1 max-lg:col-span-full lg:order-2 lg:min-h-0">
            <Shaking tz={tz} picks={strips} pending={streams.isPending || net.isPending} />
            {sixHours}
          </div>
          <div className="flex min-w-0 flex-col gap-3 max-lg:order-2 lg:order-1 lg:min-h-0">
            {camera}
            <StationMap doc={doc} volcano={id} name={name} stations={stations} wall={wall} />
          </div>
          <div className="relative order-3 min-w-0 md:min-h-96 lg:min-h-0">{happened}</div>
        </div>
      )}
      <Trust stations={stations} healthState={P(health)} sites={sites} rota={rota.data} rotaState={P(rota)} nameOf={nameOf} clock={clock} />
      {dialog && <RecordDialog state={dialog} volcano={id} name={name} tz={tz} onClose={() => setDialog(null)} />}
    </div>
  );
}

/** Heights come from two places: either one is enough to draw, and the lane is down only when both are. */
function plumeState(a: api.PartState, b: api.PartState): api.PartState {
  if (a === "ok" || b === "ok") return "ok";
  return a === "loading" || b === "loading" ? "loading" : a === "down" || b === "down" ? "down" : "forbidden";
}
