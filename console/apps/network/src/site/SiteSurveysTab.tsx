import { useState } from "react";
import { FileText, Plus } from "lucide-react";
import { useT } from "@openkaldera/app-sdk";
import { formatDateTime } from "@openkaldera/sdk";
import { Button, Container, EmptyState, Table, Td, Th } from "@openkaldera/ui";
import { DatasetDialog, type NetworkDocument } from "@openkaldera/registry";
import { networkMessages } from "../messages";

export function SiteSurveysTab({ doc, siteId, recordReason }: { doc: NetworkDocument; siteId: string; recordReason: string | undefined }) {
  const t = useT(networkMessages);
  const [recording, setRecording] = useState(false);
  const datasets = doc.datasets.filter((d) => d.site_id === siteId);
  return (
    <>
    <Container
      title={t("surveysTitle")}
      description={t("surveysDescription")}
      actions={
        <Button variant="primary" onClick={() => setRecording(true)} disabled={!!recordReason} disabledReason={recordReason}>
            <Plus aria-hidden className="size-4" />
          {t("recordDataset")}
        </Button>
      }
      flush
    >
      {datasets.length === 0 ? (
        <EmptyState icon={FileText} title={t("noSurveys")} description={t("noSurveysBody")} />
      ) : (
        <Table label={t("datasets")}>
          <thead>
            <tr>
              <Th>{t("titleCol")}</Th>
              <Th>{t("kind")}</Th>
              <Th>{t("level")}</Th>
              <Th>{t("captureWindow")}</Th>
              <Th>{t("derivedFrom")}</Th>
            </tr>
          </thead>
          <tbody>
            {datasets.map((d) => (
              <tr key={d.id}>
                <Td className="font-medium">{d.title}</Td>
                <Td className="uppercase">{d.kind}</Td>
                <Td>{d.processing_level}</Td>
                <Td mono>{t("window", { from: formatDateTime(d.captured_from), to: formatDateTime(d.captured_to) })}</Td>
                <Td>{d.derived_from.length ? t("inputs", { count: d.derived_from.length }) : "—"}</Td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
    </Container>
      {!recordReason && <DatasetDialog open={recording} onClose={() => setRecording(false)} doc={doc} siteId={siteId} />}
    </>
  );
}
