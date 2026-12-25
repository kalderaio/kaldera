import { useState } from "react";
import { Link } from "react-router";
import { Package, Trash2 } from "lucide-react";
import { STANDARD_FLAVOR, resourceName, usePermissions, useDeleteRelease, useFleetStations, useReleases, useRollouts, type FleetStation, type Release } from "@openkaldera/sdk";
import { Badge, ConfirmDialog, Container, CopyButton, EmptyState, ErrorState, IconButton, Flashbar, ListFilter, Loading, PageHeader, Pager, ProportionBar, textMatches, usePaged, type SummaryTone } from "@openkaldera/ui";
import { agentLabel, groupReleases, shortHash, versionInUse, type VersionGroup } from "../model";
import { fmt, useUpdatesT } from "../text";

export function ReleasesPage() {
  const t = useUpdatesT();
  const releases = useReleases();
  const stations = useFleetStations();
  const rollouts = useRollouts();
  const [removing, setRemoving] = useState<Release | null>(null);
  const remove = useDeleteRelease();

  const failed = [releases, stations, rollouts].find((q) => q.isError);
  return (
    <>
      <PageHeader title={t("releasesTitle")} description={t("releasesDescription")} />
      <div className="mb-6">
        <Flashbar tone="info" title={t("uploadTitle")}>
          {t("uploadBody")}
        </Flashbar>
      </div>
      {releases.isPending || stations.isPending || rollouts.isPending ? (
        <Loading />
      ) : failed ? (
        <ErrorState error={failed.error} onRetry={() => failed.refetch()} />
      ) : (
        <Versions releases={releases.data ?? []} stations={stations.data ?? []} inUse={(g) => versionInUse(g.version, rollouts.data ?? [], "", g.flavor)} onRemove={setRemoving} />
      )}
      {removing && (
        <ConfirmDialog
          open
          title={t("deleteTitle", { version: agentLabel(removing.flavor, removing.version), platform: removing.platform })}
          description={t("deleteBody")}
          confirmLabel={t("deleteConfirm")}
          busy={remove.isPending}
          error={remove.error}
          onCancel={() => setRemoving(null)}
          onConfirm={() => remove.mutate({ flavor: removing.flavor, version: removing.version, platform: removing.platform }, { onSuccess: () => setRemoving(null) })}
        />
      )}
    </>
  );
}

function Versions({ releases, stations, inUse, onRemove }: { releases: Release[]; stations: FleetStation[]; inUse: (g: VersionGroup) => boolean; onRemove: (r: Release) => void }) {
  const t = useUpdatesT();
  const { versions, other } = groupReleases(releases, stations);
  const { rows: shown, pager } = usePaged(versions, "", 10);
  if (versions.length === 0 && other.length === 0) return <EmptyState icon={Package} title={t("noReleases")} description={t("uploadBody")} />;
  const newest = (g: VersionGroup, i: number) => versions.findIndex((x) => x.flavor === g.flavor) === i;
  const tone = (g: VersionGroup, i: number): SummaryTone => (inUse(g) ? "info" : newest(g, i) ? "ok" : "muted");
  return (
    <div className="flex flex-col gap-6">
      {stations.length > 0 && (
        <Container title={t("fleetByVersion")}>
          <ProportionBar
            label={t("fleetByVersion")}
            items={[
              ...versions.map((g, i) => ({ key: g.key, label: g.key, count: g.stations.length, tone: tone(g, i) })),
              ...(other.length ? [{ key: "__other", label: t("otherVersions"), count: other.length, tone: "warn" as const }] : []),
            ]}
          />
        </Container>
      )}
      {shown.map((g) => (
        <VersionCard key={g.key} group={g} newest={newest(g, versions.indexOf(g))} inUse={inUse(g)} onRemove={onRemove} />
      ))}
      {versions.length > 10 && <Pager page={pager.page} pageSize={pager.pageSize} total={pager.total} onPage={pager.onPage} noun={t("versionsNoun")} />}
      {other.length > 0 && (
        <Container title={t("otherVersions")} description={t("otherVersionsHint")}>
          <StationChips stations={other} label={t("otherVersions")} withVersion />
        </Container>
      )}
    </div>
  );
}

function VersionCard({ group: g, newest, inUse, onRemove }: { group: VersionGroup; newest: boolean; inUse: boolean; onRemove: (r: Release) => void }) {
  const t = useUpdatesT();
  const buildName = (b: Release) => b.name || resourceName("agent_release", b.flavor, b.version, b.platform);
  const perms = usePermissions(g.builds.map(buildName), ["fleet.releases.delete"]);
  return (
    <Container
      title={
        <span className="flex flex-wrap items-center gap-2">
          <span className="font-mono">{g.version}</span>
          {g.flavor !== STANDARD_FLAVOR && <Badge tone="info">{t("flavorBadge", { flavor: g.flavor })}</Badge>}
          {newest && <Badge tone="ok">{t("newest")}</Badge>}
          {inUse && <Badge tone="info">{t("inRollout")}</Badge>}
        </span>
      }
      description={[t("versionStations", { count: g.stations.length }), g.uploadedAt ? t("versionUploaded", { when: fmt.dateTime(g.uploadedAt) }) : ""].filter(Boolean).join(" · ")}
    >
      <div className="flex flex-col gap-5">
        <ul aria-label={t("buildsLabel", { version: g.key })} className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {g.builds.map((b) => (
            <li key={b.platform} className="flex flex-col gap-2 rounded-lg border border-line p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-sm font-medium text-fg">{b.platform}</span>
                <span className="type-caption tabular-nums text-fg-muted">{fmt.bytes(b.size)}</span>
              </div>
              <div className="flex items-center gap-2">
                <span className="type-caption text-fg-muted">{t("sha256")}</span>
                <code className="truncate font-mono text-xs text-fg" title={b.sha256}>
                  {shortHash(b.sha256)}
                </code>
                <CopyButton text={b.sha256} label={t("copySha", { version: agentLabel(b.flavor, b.version), platform: b.platform })} />
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="type-caption text-fg-muted">{t("buildUploaded", { when: b.uploaded_at ? fmt.ago(b.uploaded_at) : "—", who: b.uploaded_by || "—" })}</span>
                {perms.can("fleet.releases.delete", buildName(b) ?? "") && (
                  <IconButton
                    variant="ghost"
                    icon={Trash2}
                    label={t("deleteBuild", { version: agentLabel(b.flavor, b.version), platform: b.platform })}
                    disabled={inUse}
                    disabledReason={t("deleteInUse")}
                    onClick={() => onRemove(b)}
                  />
                )}
              </div>
            </li>
          ))}
        </ul>
        {g.stations.length > 0 && <StationChips stations={g.stations} label={t("stationsOnVersion", { version: g.key })} />}
      </div>
    </Container>
  );
}

function StationChips({ stations, label, withVersion }: { stations: FleetStation[]; label: string; withVersion?: boolean }) {
  const t = useUpdatesT();
  const [query, setQuery] = useState("");
  return (
    <div className="flex flex-col gap-2">
      <ListFilter count={stations.length} value={query} onChange={setQuery} />
      <ul aria-label={label} className="flex max-h-40 flex-wrap gap-1.5 overflow-y-auto">
        {stations
          .filter((s) => textMatches(query, `${s.station_id} ${s.platform} ${s.agent_version}`))
          .sort((a, b) => a.station_id.localeCompare(b.station_id))
          .sort((a, b) => a.station_id.localeCompare(b.station_id))
          .map((s) => (
            <li key={s.station_id}>
              <Link
                to={`/stations/${encodeURIComponent(s.station_id)}`}
                title={s.platform || t("noPlatform")}
                className="inline-flex items-center gap-1.5 rounded-md border border-line px-2 py-1 font-mono text-xs text-fg hover:bg-surface-2"
              >
                <span aria-hidden className={`size-2 rounded-full ${s.status === "online" ? "bg-ok" : "bg-fg-subtle"}`} />
                {withVersion ? t("onVersion", { station: s.station_id, version: agentLabel(s.flavor, s.agent_version) }) : s.station_id}
                {s.platform && <span className="text-fg-muted">{s.platform}</span>}
              </Link>
            </li>
          ))}
      </ul>
    </div>
  );
}
