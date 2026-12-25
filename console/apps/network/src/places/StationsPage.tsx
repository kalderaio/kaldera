import { useState } from "react";
import { Link } from "react-router";
import { Plus } from "lucide-react";
import { useT } from "@openkaldera/app-sdk";
import { usePlatformPermissions } from "@openkaldera/sdk";
import { Badge, Button, Container, EmptyState, FilterBar, PageHeader, StatusIndicator, Table, TableFooter, Td, Th } from "@openkaldera/ui";
import { SiteDialog } from "@openkaldera/registry";
import { networkMessages } from "../messages";
import { WithNetwork, type NetworkData } from "../shared/data";
import { FilterSelect, RetiredToggle, useUrlFilters } from "../shared/filters";
import { linksState, stationRows, type StationFilter } from "../shared/model";
import { PlaceActions } from "../shared/PlaceActions";
import { useManageablePlaces } from "../shared/perms";
import { RetiredBadge } from "../shared/RetiredBadge";
import { LinkDot } from "./LinkDot";

/** Every station: whether it reports, which post its data passes through, the state of its links. */
export function StationsPage() {
  return <WithNetwork>{(d) => <Stations {...d} />}</WithNetwork>;
}

function Stations({ doc, stationStatus, probes }: NetworkData) {
  const t = useT(networkMessages);
  const create = usePlatformPermissions(["registry.sites.create"]);
  const [f, setF] = useUrlFilters(["q", "status", "via", "retired"] as const);
  const [adding, setAdding] = useState(false);
  const filter: StationFilter = { q: f.q, status: f.status as StationFilter["status"], via: f.via, retired: f.retired === "1" };
  const rows = stationRows(doc, stationStatus, filter);
  const all = stationRows(doc, stationStatus, { q: "", status: "", via: "", retired: true });
  const manageable = useManageablePlaces(rows.map((r) => r.site.id));
  const actionsCol = rows.some((r) => manageable(r.site.id));
  const vias = [...new Map(all.filter((r) => r.via).map((r) => [r.via!.id, r.via!])).values()];

  return (
    <>
      <PageHeader
        title={t("stations")}
        description={t("stationsDescription")}
        actions={
          <Button variant="primary" onClick={() => setAdding(true)} disabled={!!create.reason("registry.sites.create")} disabledReason={create.reason("registry.sites.create")}>
            <Plus aria-hidden className="size-4" />
            {t("addStation")}
          </Button>
        }
      />
      {adding && <SiteDialog open onClose={() => setAdding(false)} doc={doc} initialKind="station" kinds={["station"]} />}

      <Container flush>
        <FilterBar label={t("filterStations")} value={f.q} onChange={(v) => setF("q", v)} placeholder={t("filterStationsPlaceholder")} count={rows.length} />
        <div className="flex flex-wrap items-center gap-x-[min(1.25rem,var(--d-gap-l))] gap-y-2 border-b border-line px-[var(--d-pad)] py-2.5">
          <FilterSelect
            label={t("status")}
            value={f.status}
            onChange={(v) => setF("status", v)}
            options={[
              { value: "", label: t("any") },
              { value: "online", label: t("online") },
              { value: "offline", label: t("offline") },
              { value: "never_seen", label: t("neverConnected") },
              { value: "planned", label: t("planned") },
            ]}
          />
          <FilterSelect label={t("via")} value={f.via} onChange={(v) => setF("via", v)} options={[{ value: "", label: t("any") }, ...vias.map((v) => ({ value: v.id, label: v.display_name }))]} />
          <RetiredToggle label={t("showRetired")} checked={filter.retired} onChange={(v) => setF("retired", v ? "1" : "")} />
        </div>
        {rows.length === 0 ? (
          <EmptyState title={t("noMatch")} description={t("noMatchBody")} />
        ) : (
          <>
            <Table label={t("stations")}>
              <thead>
                <tr>
                  <Th>{t("station")}</Th>
                  <Th>{t("status")}</Th>
                  <Th>{t("via")}</Th>
                  <Th>{t("linksCol")}</Th>
                  <Th align="right">{t("instruments")}</Th>
                  <Th>{t("classification")}</Th>
                  {actionsCol && <Th align="right">{t("actions")}</Th>}
                </tr>
              </thead>
              <tbody>
                {rows.map(({ site, status, via, retired }) => (
                  <tr key={site.id} className={retired ? "opacity-60" : "hover:bg-surface-2/60"}>
                    <Td>
                      <Link to={`/network/sites/${encodeURIComponent(site.id)}`} className="font-medium text-link hover:underline">
                        {site.code}
                      </Link>
                      <div className="text-xs text-fg-muted">{site.display_name}</div>
                    </Td>
                    <Td>{retired ? <RetiredBadge site={site} /> : status === "planned" ? <Badge tone="info">{t("planned")}</Badge> : status === "facility" ? "—" : <StatusIndicator status={status} />}</Td>
                    <Td>{via ? via.display_name : <span className="text-fg-subtle">{t("none")}</span>}</Td>
                    <Td>
                      <LinkDot state={linksState(doc, site.id, probes)} />
                    </Td>
                    <Td align="right" className="tabular-nums">
                      {doc.instruments.filter((i) => i.site_id === site.id).length}
                    </Td>
                    <Td>
                      <Badge tone={site.classification === "restricted" ? "warn" : "neutral"}>{site.classification}</Badge>
                    </Td>
                    {actionsCol && (
                      <Td align="right">
                        <PlaceActions doc={doc} site={site} />
                      </Td>
                    )}
                  </tr>
                ))}
              </tbody>
            </Table>
            <TableFooter shown={rows.length} total={all.length} noun={t("stationsNoun")} />
          </>
        )}
      </Container>
    </>
  );
}
