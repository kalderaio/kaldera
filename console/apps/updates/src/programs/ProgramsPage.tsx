import { Link } from "react-router";
import { Boxes } from "lucide-react";
import { clsx } from "clsx";
import { useFleetStations, usePrograms, type FleetStation, type Program } from "@openkaldera/sdk";
import { EmptyState, ErrorState, Flashbar, Loading, PageHeader, Verdict } from "@openkaldera/ui";
import { countProgramMarks, programStations, programVersions, programsStatus, programsVerdict, type ProgramsVerdict } from "../model";
import { useUpdatesT } from "../text";
import { ProgramGlyph, ProgramLegend, useProgramText } from "./parts";

export function ProgramPackNote() {
  const t = useUpdatesT();
  return (
    <div className="mb-6">
      <Flashbar tone="info" title={t("programUploadTitle")}>
        {t("programUploadBody")}
      </Flashbar>
    </div>
  );
}

const verdictKey = (v: ProgramsVerdict) => (v.programs === 0 ? "programsVerdictNone" : v.failing ? "programsVerdictFailing" : v.updating ? "programsVerdictUpdating" : "programsVerdictOk");

export function ProgramsPage() {
  const t = useUpdatesT();
  const programs = usePrograms();
  const stations = useFleetStations();
  const failed = [programs, stations].find((q) => q.isError);
  return (
    <>
      <PageHeader title={t("programsTitle")} description={t("programsDescription")} />
      <ProgramPackNote />
      {programs.isPending || stations.isPending ? (
        <Loading />
      ) : failed ? (
        <ErrorState error={failed.error} onRetry={() => failed.refetch()} />
      ) : (
        <Tiles programs={programs.data ?? []} stations={stations.data ?? []} />
      )}
    </>
  );
}

function Tiles({ programs, stations }: { programs: Program[]; stations: FleetStation[] }) {
  const t = useUpdatesT();
  const v = programsVerdict(programs, stations);
  if (programs.length === 0)
    return (
      <>
        <Verdict status="unknown">{t("programsVerdictNone")}</Verdict>
        <EmptyState icon={Boxes} title={t("noPrograms")} description={t("programUploadBody")} />
      </>
    );
  return (
    <div className="flex flex-col gap-4">
      <Verdict status={programsStatus(v)} detail={t("programsVerdictDetail")}>
        {t(verdictKey(v), { programs: v.programs, stations: v.stations, failing: v.failing, updating: v.updating })}
      </Verdict>
      <ul aria-label={t("programsList")} className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {[...programs]
          .sort((a, b) => a.id.localeCompare(b.id))
          .map((p) => (
            <ProgramTile key={p.id} program={p} stations={stations} />
          ))}
      </ul>
      <ProgramLegend />
    </div>
  );
}

function ProgramTile({ program: p, stations }: { program: Program; stations: FleetStation[] }) {
  const t = useUpdatesT();
  const pt = useProgramText();
  const latest = programVersions(p)[0];
  const rows = programStations(p, stations);
  const counts = countProgramMarks(rows);
  return (
    <li className={clsx("flex min-w-0 flex-col gap-3 rounded-xl border bg-surface p-4 shadow-card", counts.failing ? "border-bad/50" : "border-line")}>
      <div className="flex items-start justify-between gap-2">
        <h2 className="type-heading min-w-0 truncate">
          <Link to={`/updates/programs/${encodeURIComponent(p.id)}`} className="font-mono text-link hover:underline">
            {p.id}
          </Link>
        </h2>
        <span className="shrink-0 font-mono text-sm text-fg">{latest ? t("latestVersion", { version: latest.version }) : t("noReleasesShort")}</span>
      </div>
      {latest && latest.command.length > 0 && (
        <code title={latest.command.join(" ")} className="block truncate rounded-md bg-surface-2 px-2 py-1 font-mono text-xs text-fg">
          {latest.command.join(" ")}
        </code>
      )}
      {latest && (
        <ul aria-label={t("platformsOf", { program: p.id, version: latest.version })} className="flex flex-wrap gap-1">
          {latest.platforms.map((pl) => (
            <li key={pl} className="rounded border border-line px-1.5 py-0.5 font-mono text-xs text-fg-muted">
              {pt.platform(pl)}
            </li>
          ))}
        </ul>
      )}
      {rows.length > 0 ? (
        <ul aria-label={t("programStationsOf", { program: p.id })} className="flex flex-wrap gap-1">
          {rows.map((r) => {
            const label = t("stationButton", { station: r.id, state: t(`pmark_${r.mark}`) });
            return (
              <li key={r.id} title={label} className="inline-flex">
                <ProgramGlyph mark={r.mark} size={16} />
                <span className="sr-only">{label}</span>
              </li>
            );
          })}
        </ul>
      ) : null}
      <p className="type-caption text-fg-muted">
        {rows.length ? t("programStationsCount", { count: rows.length, failing: counts.failing }) : t("programNoStations")}
      </p>
    </li>
  );
}
