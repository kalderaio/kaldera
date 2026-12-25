import { useState } from "react";
import { useParams } from "react-router";
import { Boxes, Plus, Trash2 } from "lucide-react";
import { resourceName, usePermissions, useDeleteProgramRelease, useFleetStations, usePrograms, useRollouts, useUnassignProgram, type FleetStation, type Program, type ProgramRelease, type Rollout } from "@openkaldera/sdk";
import { Button, ConfirmDialog, Container, CopyButton, EmptyState, ErrorState, IconButton, ListFilter, Loading, PageHeader, Pager, Table, Td, TextLink, textMatches, Th, usePaged, Verdict } from "@openkaldera/ui";
import { countProgramMarks, programReleaseInUse, programStations, programVersions, shortHash, type ProgramStation } from "../model";
import { WhoHasAccess } from "@openkaldera/registry";
import { useAssignable } from "../perms";
import { fmt, useUpdatesT } from "../text";
import { AssignDrawer } from "./AssignDrawer";
import { ProgramGlyph, ProgramLegend, useProgramText } from "./parts";

export function ProgramPage() {
  const t = useUpdatesT();
  const { name = "" } = useParams();
  const programs = usePrograms();
  const stations = useFleetStations();
  const rollouts = useRollouts();
  const [assigning, setAssigning] = useState(false);
  const p = programs.data?.find((x) => x.id === name);
  const failed = [programs, stations, rollouts].find((q) => q.isError);
  const assignable = useAssignable((stations.data ?? []).map((s) => s.station_id));
  return (
    <>
      <PageHeader
        title={name}
        description={t("programDescription")}
        actions={
          p ? (
            <Button variant="primary" onClick={() => setAssigning(true)} disabled={!assignable.any} disabledReason={assignable.reason}>
              <Plus aria-hidden className="size-4" />
              {t("assignStation")}
            </Button>
          ) : undefined
        }
      />
      {programs.isPending || stations.isPending || rollouts.isPending ? (
        <Loading />
      ) : failed ? (
        <ErrorState error={failed.error} onRetry={() => failed.refetch()} />
      ) : !p ? (
        <EmptyState icon={Boxes} title={t("programNotFound", { program: name })} description={t("programNotFoundBody")} />
      ) : (
        <Detail program={p} stations={stations.data ?? []} rollouts={rollouts.data ?? []} />
      )}
      {assigning && p && <AssignDrawer program={p} stations={stations.data ?? []} onClose={() => setAssigning(false)} />}
    </>
  );
}

function Detail({ program: p, stations, rollouts }: { program: Program; stations: FleetStation[]; rollouts: Rollout[] }) {
  const t = useUpdatesT();
  const rows = programStations(p, stations);
  const counts = countProgramMarks(rows);
  const latest = programVersions(p)[0];
  const onLatest = latest ? rows.filter((r) => r.status?.version === latest.version).length : 0;
  return (
    <div className="flex flex-col gap-6">
      <Verdict
        status={rows.length === 0 ? "unknown" : counts.failing ? "stopped" : "ok"}
        detail={latest && rows.length ? t("programVerdictDetail", { version: latest.version, count: onLatest, total: rows.length }) : undefined}
      >
        {rows.length === 0
          ? t("programVerdictUnassigned", { program: p.id })
          : counts.failing
            ? t("programVerdictFailing", { program: p.id, failing: counts.failing, total: rows.length })
            : counts.updating
              ? t("programVerdictUpdating", { program: p.id, updating: counts.updating, total: rows.length })
              : t("programVerdictOk", { program: p.id, running: counts.running, total: rows.length })}
      </Verdict>
      <Stations program={p} rows={rows} stations={stations} />
      <Releases program={p} stations={stations} rollouts={rollouts} />
      <WhoHasAccess resource={p.name || resourceName("program", p.id)} label={p.id} />
    </div>
  );
}

function Stations({ program: p, rows, stations }: { program: Program; rows: ProgramStation[]; stations: FleetStation[] }) {
  const t = useUpdatesT();
  const assignable = useAssignable(rows.map((r) => r.id));
  const actionsCol = assignable.any;
  const pt = useProgramText();
  const [editing, setEditing] = useState<ProgramStation | null>(null);
  const [removing, setRemoving] = useState<ProgramStation | null>(null);
  const unassign = useUnassignProgram();
  const [query, setQuery] = useState("");
  const { rows: shown, pager } = usePaged(rows.filter((r) => textMatches(query, `${r.id} ${t(`pmark_${r.mark}`)} ${r.status?.version ?? ""}`)), query);
  return (
    <Container title={t("programStationsTitle")} description={t("programStationsCount", { count: rows.length, failing: countProgramMarks(rows).failing })} actions={<ListFilter count={rows.length} value={query} onChange={setQuery} />} flush>
      {rows.length === 0 ? (
        <p className="p-5 text-sm text-fg-muted">{t("programNoStationsBody")}</p>
      ) : (
        <>
          <div className="flex flex-col gap-3 border-b border-line p-5">
            <ul aria-label={t("programStationsOf", { program: p.id })} tabIndex={0} className="flex max-h-40 flex-wrap gap-1.5 overflow-y-auto">
              {rows.map((r) => (
                <li key={r.id} className="inline-flex items-center gap-1.5 rounded-md border border-line px-2 py-1 font-mono text-xs text-fg">
                  <ProgramGlyph mark={r.mark} />
                  <span>{r.id}</span>
                  <span className="text-fg-muted">{r.status?.version || "—"}</span>
                  <span className="sr-only">{t(`pmark_${r.mark}`)}</span>
                </li>
              ))}
            </ul>
            <ProgramLegend />
          </div>
          <Table label={t("programStationsTitle")}>
            <thead>
              <tr>
                <Th>{t("colStation")}</Th>
                <Th>{t("colState")}</Th>
                <Th>{t("stationVersion")}</Th>
                <Th>{t("programTarget")}</Th>
                <Th>{t("programRun")}</Th>
                <Th>{t("stationUpdate")}</Th>
                <Th align="right">{t("programRestarts")}</Th>
                <Th>{t("stationDetail")}</Th>
                {actionsCol && (
                  <Th>
                    <span className="sr-only">{t("colActions")}</span>
                  </Th>
                )}
              </tr>
            </thead>
            <tbody>
              {shown.map((r) => (
                <tr key={r.id}>
                  <Td mono>
                    <TextLink to={`/stations/${encodeURIComponent(r.id)}`}>
                      {r.id}
                    </TextLink>
                  </Td>
                  <Td className="whitespace-nowrap">
                    <span className="inline-flex items-center gap-1.5">
                      <ProgramGlyph mark={r.mark} />
                      {t(`pmark_${r.mark}`)}
                    </span>
                  </Td>
                  <Td mono>{r.status?.version || "—"}</Td>
                  <Td mono>{r.status?.target || "—"}</Td>
                  <Td>{r.status ? pt.run(r.status.run) : "—"}</Td>
                  <Td>{r.status ? pt.update(r.status.update) : "—"}</Td>
                  <Td align="right">{r.status ? r.status.restarts : "—"}</Td>
                  <Td className="max-w-[16rem]">
                    <span className="line-clamp-2 break-words font-mono text-xs text-fg-muted" title={r.status?.detail || undefined}>
                      {r.status?.detail || "—"}
                    </span>
                  </Td>
                  {actionsCol && (
                    <Td className="whitespace-nowrap">
                      {assignable.can(r.id) && (
                        <div className="flex gap-1">
                          <Button
                            size="sm"
                            aria-label={t("changeOn", { station: r.id })}
                            onClick={() => setEditing(r)}
                          >
                            {t("change")}
                          </Button>
                          <Button size="sm" variant="ghost" aria-label={t("removeFrom", { station: r.id })} onClick={() => setRemoving(r)}>
                            {t("remove")}
                          </Button>
                        </div>
                      )}
                    </Td>
                  )}
                </tr>
              ))}
            </tbody>
          </Table>
          {rows.length > 25 && <Pager {...pager} noun={t("stationsNoun")} />}
        </>
      )}
      {editing && <AssignDrawer program={p} stations={stations} fixed={{ station: editing.id, version: editing.status?.target || editing.status?.version || "" }} onClose={() => setEditing(null)} />}
      {removing && (
        <ConfirmDialog
          open
          title={t("removeTitle", { program: p.id, station: removing.id })}
          description={t("removeBody")}
          confirmLabel={t("removeConfirm")}
          busy={unassign.isPending}
          error={unassign.error}
          onCancel={() => setRemoving(null)}
          onConfirm={() => unassign.mutate({ station: removing.id, name: p.id }, { onSuccess: () => setRemoving(null) })}
        />
      )}
    </Container>
  );
}

function Releases({ program: p, stations, rollouts }: { program: Program; stations: FleetStation[]; rollouts: Rollout[] }) {
  const t = useUpdatesT();
  const pt = useProgramText();
  const releaseName = (r: ProgramRelease) => r.name || resourceName("program_release", p.id, r.version, r.platform);
  const perms = usePermissions(p.releases.map(releaseName), ["fleet.releases.delete"]);
  const canDelete = (r: ProgramRelease) => perms.can("fleet.releases.delete", releaseName(r) ?? "");
  const actionsCol = p.releases.some(canDelete);
  const [removing, setRemoving] = useState<ProgramRelease | null>(null);
  const remove = useDeleteProgramRelease();
  const versions = programVersions(p);
  const { rows: shown, pager } = usePaged(versions, p.id);
  return (
    <Container title={t("programReleasesTitle")} description={t("programReleasesCount", { count: versions.length })} flush>
      {versions.length === 0 ? (
        <p className="p-5 text-sm text-fg-muted">{t("programUploadBody")}</p>
      ) : (
        <>
          <Table label={t("programReleasesTitle")}>
            <thead>
              <tr>
                <Th>{t("fieldVersion")}</Th>
                <Th>{t("stationPlatform")}</Th>
                <Th align="right">{t("buildSize")}</Th>
                <Th>{t("sha256")}</Th>
                <Th>{t("colCommand")}</Th>
                <Th>{t("colUploaded")}</Th>
                {actionsCol && (
                  <Th>
                    <span className="sr-only">{t("colActions")}</span>
                  </Th>
                )}
              </tr>
            </thead>
            <tbody>
              {shown.flatMap((g) =>
                g.releases.map((r) => {
                  const busy = programReleaseInUse(p, r, stations, rollouts);
                  return (
                    <tr key={`${r.version}/${r.platform}`}>
                      <Td mono>{r.version}</Td>
                      <Td mono>{pt.platform(r.platform)}</Td>
                      <Td align="right">{fmt.bytes(r.size)}</Td>
                      <Td className="whitespace-nowrap">
                        <code className="font-mono text-xs" title={r.sha256}>
                          {shortHash(r.sha256)}
                        </code>
                        <CopyButton text={r.sha256} label={t("copySha", { version: r.version, platform: r.platform })} />
                      </Td>
                      <Td className="max-w-[16rem]">
                        <code className="block truncate font-mono text-xs" title={r.command.join(" ")}>
                          {r.command.join(" ") || "—"}
                        </code>
                      </Td>
                      <Td className="whitespace-nowrap text-fg-muted">
                        <span title={r.uploaded_at ? fmt.dateTime(r.uploaded_at) : undefined}>{t("buildUploaded", { when: r.uploaded_at ? fmt.ago(r.uploaded_at) : "—", who: r.uploaded_by || "—" })}</span>
                      </Td>
                      {actionsCol && (
                        <Td>
                          {canDelete(r) && <IconButton
                            variant="ghost"
                            icon={Trash2}
                            label={t("deleteBuild", { version: r.version, platform: r.platform })}
                            disabled={!!busy}
                            disabledReason={busy === "assigned" ? t("deleteProgramAssigned") : busy === "rollout" ? t("deleteProgramInRollout") : undefined}
                            onClick={() => setRemoving(r)}
                          />}
                        </Td>
                      )}
                    </tr>
                  );
                }),
              )}
            </tbody>
          </Table>
          {versions.length > 25 && <Pager {...pager} noun={t("versionsNoun")} />}
        </>
      )}
      {removing && (
        <ConfirmDialog
          open
          title={t("deleteProgramTitle", { program: p.id, version: removing.version, platform: pt.platform(removing.platform) })}
          description={t("deleteProgramBody")}
          confirmLabel={t("deleteConfirm")}
          busy={remove.isPending}
          error={remove.error}
          onCancel={() => setRemoving(null)}
          onConfirm={() => remove.mutate({ name: p.id, version: removing.version, platform: removing.platform }, { onSuccess: () => setRemoving(null) })}
        />
      )}
    </Container>
  );
}
