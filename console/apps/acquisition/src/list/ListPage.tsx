import { Link } from "react-router";
import { acquisitionStateLabel, methodLabel, outputLabel, protocolLabel } from "@openkaldera/registry";
import { Container, EmptyState, PageHeader, Pager, Table, Td, Th, usePaged } from "@openkaldera/ui";
import { healthOf, HEALTH_ORDER, isRetired } from "../model";
import { WithAcquisitions, type AcquisitionData } from "../shared/data";
import { HealthBadge } from "../shared/HealthBadge";
import { RegisterAcquisition } from "../shared/RegisterAcquisition";
import { useAcquisitionT } from "../text";

/** Every acquisition as a table, retired ones last: the details behind the overview. */
export function ListPage() {
  const t = useAcquisitionT();
  return (
    <WithAcquisitions>
      {(d) => (
        <>
          <PageHeader title={t("allTitle")} description={t("allDescription")} actions={<RegisterAcquisition doc={d.doc} />} />
          <List {...d} />
        </>
      )}
    </WithAcquisitions>
  );
}

function List({ doc, live }: AcquisitionData) {
  const t = useAcquisitionT();
  const rank = (a: (typeof doc.acquisitions)[number]) => (isRetired(a) ? HEALTH_ORDER.length : HEALTH_ORDER.indexOf(healthOf(a, live)));
  const rows = [...doc.acquisitions].sort((x, y) => rank(x) - rank(y) || x.display_name.localeCompare(y.display_name));
  const paged = usePaged(rows, "acquisitions");
  if (rows.length === 0)
    return (
      <Container>
        <EmptyState title={t("verdictNone")} description={t("verdictNoneDetail")} />
      </Container>
    );
  return (
    <Container flush>
      <Table label={t("allTitle")}>
        <thead>
          <tr>
            <Th>{t("fieldName")}</Th>
            <Th>{t("fieldHealth")}</Th>
            <Th>{t("fieldState")}</Th>
            <Th>{t("fieldMethod")}</Th>
            <Th>{t("fieldProtocol")}</Th>
            <Th>{t("fieldComputer")}</Th>
            <Th>{t("fieldStation")}</Th>
            <Th>{t("fieldOutput")}</Th>
          </tr>
        </thead>
        <tbody>
          {paged.rows.map((a) => (
            <tr key={a.id}>
              <Td>
                <Link to={`/acquisition/${encodeURIComponent(a.id)}`} className="font-medium text-link hover:underline">
                  {a.display_name}
                </Link>
              </Td>
              <Td>{isRetired(a) ? "—" : <HealthBadge health={healthOf(a, live)} />}</Td>
              <Td>{acquisitionStateLabel(a.state)}</Td>
              <Td>{methodLabel(a.method)}</Td>
              <Td>{protocolLabel(a.protocol)}</Td>
              <Td>{doc.assets.find((x) => x.id === a.host_asset_id)?.asset_tag ?? a.host_asset_id}</Td>
              <Td>{a.station_code || "—"}</Td>
              <Td>{a.output_detail ? t("outputWith", { output: outputLabel(a.output), detail: a.output_detail }) : outputLabel(a.output)}</Td>
            </tr>
          ))}
        </tbody>
      </Table>
      <Pager {...paged.pager} noun={t("acquisitionsNoun")} />
    </Container>
  );
}
