import { PROGRAM_RUN_STATES, PROGRAM_UPDATE_STATES, useFleetStations, type StationProgram } from "@openkaldera/sdk";
import { KeyValuePairs, Loading } from "@openkaldera/ui";
import { ANY_PLATFORM, PROGRAM_MARKS, programMark, type ProgramMark, type StationMark } from "../model";
import { MarkGlyph } from "../MarkGlyph";
import { fmt, useUpdatesT } from "../text";

const GLYPH: Record<ProgramMark, StationMark> = { running: "done", updating: "updating", failing: "failed", absent: "waiting", offline: "offline" };

export function ProgramGlyph({ mark, size }: { mark: ProgramMark; size?: number }) {
  return <MarkGlyph mark={GLYPH[mark]} size={size} />;
}

export function ProgramLegend() {
  const t = useUpdatesT();
  return (
    <ul aria-label={t("programLegendLabel")} className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-fg-muted">
      {PROGRAM_MARKS.map((m) => (
        <li key={m} className="inline-flex items-center gap-1.5">
          <ProgramGlyph mark={m} />
          {t(`pmark_${m}`)}
        </li>
      ))}
    </ul>
  );
}

export function useProgramText() {
  const t = useUpdatesT();
  return {
    run: (run: string) => ((PROGRAM_RUN_STATES as readonly string[]).includes(run) ? t(`run_${run as (typeof PROGRAM_RUN_STATES)[number]}`) : run || t("unknown")),
    update: (u: string) => ((PROGRAM_UPDATE_STATES as readonly string[]).includes(u) ? t(`updateState_${u as (typeof PROGRAM_UPDATE_STATES)[number]}`) : u || t("programUpdateNone")),
    platform: (p: string) => (p === ANY_PLATFORM ? t("platformAny") : p),
  };
}

/** A program's state on one station, from the station's last heartbeat. */
export function ProgramStatusPanel({ station, program }: { station: string; program: string }) {
  const t = useUpdatesT();
  const q = useFleetStations();
  if (q.isPending) return <Loading />;
  const s = q.data?.find((x) => x.station_id === station);
  const status = s?.programs.find((p) => p.name === program);
  return (
    <section aria-label={t("programOnStation", { program })} className="flex flex-col gap-3 rounded-lg border border-line p-3">
      <h3 className="text-sm font-semibold text-fg">{t("programOnStation", { program })}</h3>
      <ProgramStatusFacts mark={programMark(s, status)} status={status} />
    </section>
  );
}

export function ProgramStatusFacts({ mark, status }: { mark: ProgramMark; status: StationProgram | undefined }) {
  const t = useUpdatesT();
  const pt = useProgramText();
  return (
    <>
      <p className="inline-flex items-center gap-2 text-sm font-medium text-fg">
        <ProgramGlyph mark={mark} size={14} />
        {t(`pmark_${mark}`)}
      </p>
      {status ? (
        <>
          <KeyValuePairs
            columns={2}
            items={[
              { label: t("programRun"), value: pt.run(status.run) },
              { label: t("stationUpdate"), value: pt.update(status.update) },
              { label: t("stationVersion"), value: status.version || t("unknown") },
              { label: t("programTarget"), value: status.target || t("unknown") },
              { label: t("programRestarts"), value: status.restarts },
              { label: t("programSince"), value: status.since ? fmt.ago(status.since) : "—" },
            ]}
          />
          {status.detail && <p className="whitespace-pre-wrap break-words rounded-lg bg-surface-2 p-3 font-mono text-xs text-fg">{status.detail}</p>}
        </>
      ) : (
        <p className="text-sm text-fg-muted">{t("programNotReported")}</p>
      )}
    </>
  );
}
