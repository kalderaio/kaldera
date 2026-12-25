import { useMemo, useState } from "react";
import { useT } from "@openkaldera/app-sdk";
import { stationsMessages } from "./messages";
import { clsx } from "clsx";
import { usePlatformPermissions, useStationStatus } from "@openkaldera/sdk";
import { RegisterStation } from "./register/RegisterStation";
import { Button, Container, EmptyState, ErrorState, FilterBar, Loading, PageHeader, TableFooter } from "@openkaldera/ui";
import { formatNumber } from "@openkaldera/sdk";
import type { StationStatus } from "@openkaldera/sdk";
import { StationTable } from "@openkaldera/sdk";

const FILTERS: { value: "all" | StationStatus; label: "filterAll" | "filterOnline" | "filterOffline" | "filterNeverSeen" }[] = [
  { value: "all", label: "filterAll" },
  { value: "online", label: "filterOnline" },
  { value: "offline", label: "filterOffline" },
  { value: "never_seen", label: "filterNeverSeen" },
];

/** The station agents (device service) page: status filter, search and the table. */
export function AgentsPage() {
  const t = useT(stationsMessages);
  return (
    <>
      <PageHeader title={t("agentsTitle")} description={t("fieldStationsAndTheir")} />
      <AgentList />
    </>
  );
}

function AgentList() {
  const t = useT(stationsMessages);
  const status = useStationStatus();
  const [filter, setFilter] = useState<"all" | StationStatus>("all");
  const [query, setQuery] = useState("");
  const [registering, setRegistering] = useState(false);
  const register = usePlatformPermissions(["iam.serviceTokens.create"]);

  const all = status.data?.stations ?? [];
  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return all.filter(
      (s) => (filter === "all" || s.status === filter) && (q === "" || s.station_id.toLowerCase().includes(q)),
    );
  }, [all, filter, query]);

  const counts = {
    all: all.length,
    online: all.filter((s) => s.status === "online").length,
    offline: all.filter((s) => s.status === "offline").length,
    never_seen: all.filter((s) => s.status === "never_seen").length,
  };

  return (
    <>
      {registering && <RegisterStation open onClose={() => setRegistering(false)} />}
      <Container
        actions={
          <Button variant="primary" onClick={() => setRegistering(true)} disabled={!register.can("iam.serviceTokens.create")} disabledReason={register.reason("iam.serviceTokens.create")}>
            {t("registerStation")}
          </Button>
        }
        flush
      >
        <div className="flex flex-wrap gap-1 border-b border-line px-5 pt-3" role="group" aria-label={t("statusFilter")}>
          {FILTERS.map((f) => (
            <button
              key={f.value}
              type="button"
              aria-pressed={filter === f.value}
              onClick={() => setFilter(f.value)}
              className={clsx(
                "-mb-px flex items-center gap-2 border-b-2 px-3 pb-2.5 text-sm",
                filter === f.value ? "border-accent font-medium text-fg" : "border-transparent text-fg-muted hover:text-fg",
              )}
            >
              {t(f.label)}
              <span className="rounded bg-surface-2 px-1.5 text-xs tabular-nums text-fg-muted">{formatNumber(counts[f.value])}</span>
            </button>
          ))}
        </div>
        <FilterBar
          label={t("filterStationsById")}
          value={query}
          onChange={setQuery}
          placeholder={t("filterByStationId")}
          count={rows.length}
        />

        {status.isPending && <Loading label={t("loadingStations")} />}
        {status.isError && (
          <div className="p-5">
            <ErrorState error={status.error} onRetry={() => status.refetch()} />
          </div>
        )}
        {status.data && rows.length === 0 && (
          <EmptyState
            title={counts.all === 0 ? t("noStationsRegistered") : t("noStationsMatch")}
            description={counts.all === 0 ? t("stationsAppearHereOnce") : t("tryADifferentFilter")}
          />
        )}
        {rows.length > 0 && (
          <>
            <StationTable rows={rows} label={t("stations")} />
            <TableFooter shown={rows.length} total={all.length} noun={t("stationsNoun")} />
          </>
        )}
      </Container>
    </>
  );
}
