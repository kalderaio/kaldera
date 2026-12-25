import { useState } from "react";
import { Plus } from "lucide-react";
import { useT } from "@openkaldera/app-sdk";
import { formatDateTime } from "@openkaldera/sdk";
import { Button, Container, EmptyState, Table, Td, Th } from "@openkaldera/ui";
import { ReadingDialog, siteLabel, type NetworkDocument } from "@openkaldera/registry";
import { networkMessages } from "../messages";

export function SiteReadingsTab({ doc, siteId, recordReason }: { doc: NetworkDocument; siteId: string; recordReason: string | undefined }) {
  const t = useT(networkMessages);
  const [reading, setReading] = useState(false);
  const readings = doc.manual_observations.filter((m) => m.site_id === siteId);
  const nameOf = (id: string) => {
    const s = doc.sites.find((x) => x.id === id);
    return s ? siteLabel(s) : id;
  };
  return (
    <>
    <Container
      title={t("readingsTitle")}
      description={t("readingsDescription")}
      actions={
        <Button variant="primary" onClick={() => setReading(true)} disabled={!!recordReason} disabledReason={recordReason}>
            <Plus aria-hidden className="size-4" />
          {t("recordReading")}
        </Button>
      }
      flush
    >
      {readings.length === 0 ? (
        <EmptyState title={t("noReadings")} description={t("noReadingsBody")} />
      ) : (
        <Table label={t("readingsTitle")}>
          <thead>
            <tr>
              <Th>{t("observed")}</Th>
              <Th>{t("parameter")}</Th>
              <Th align="right">{t("value")}</Th>
              <Th>{t("method")}</Th>
              <Th>{t("observer")}</Th>
              <Th>{t("observedFrom")}</Th>
            </tr>
          </thead>
          <tbody>
            {readings.map((m) => (
              <tr key={m.id}>
                <Td className="whitespace-nowrap text-fg-muted">{formatDateTime(m.observed_at)}</Td>
                <Td>{m.parameter}</Td>
                <Td align="right" className="type-figure">
                  {t("valueUnit", { value: m.value, unit: m.unit })}
                </Td>
                <Td>{m.method || "—"}</Td>
                <Td>{m.observer || "—"}</Td>
                <Td>{m.observed_from_site_id ? nameOf(m.observed_from_site_id) : "—"}</Td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
    </Container>
      {!recordReason && <ReadingDialog open={reading} onClose={() => setReading(false)} siteId={siteId} doc={doc} />}
    </>
  );
}
