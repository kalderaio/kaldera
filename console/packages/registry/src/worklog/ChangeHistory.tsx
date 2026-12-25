import { format, useT } from "@openkaldera/i18n";
import { Badge, Container, EmptyState, Pager, Table, Td, Th, usePaged, When } from "@openkaldera/ui";
import { registryMessages } from "../messages";
import type { NetworkDocument } from "../schema";
import { changeHistory } from "./model";

/**
 * What the system recorded about an object: when it was created and changed, files added and removed, lifecycle
 * changes and withdrawn work records. The audit trail, kept apart from the work log; hash-chained like it.
 */
export function ChangeHistory({ doc, objectType, objectId }: { doc: NetworkDocument; objectType: string; objectId: string }) {
  const t = useT(registryMessages);
  const entries = changeHistory(doc, objectType, objectId);
  const paged = usePaged(entries, `${objectType}/${objectId}`);
  const kindText = (k: string) => (`hk_${k}` in registryMessages.en ? format(registryMessages, `hk_${k}` as never) : k);
  return (
    <Container title={t("historyTitle")} description={t("historyDescription")} flush>
      {entries.length === 0 ? (
        <EmptyState title={t("historyEmpty")} description={t("historyDescription")} />
      ) : (
        <>
          <Table label={t("historyTitle")}>
            <thead>
              <tr>
                <Th>{t("historyWhen")}</Th>
                <Th>{t("historyWho")}</Th>
                <Th>{t("historyChange")}</Th>
                <Th>{t("historyEntry")}</Th>
              </tr>
            </thead>
            <tbody>
              {paged.rows.map((e) => (
                <tr key={e.id}>
                  <Td>
                    <When at={e.at} />
                  </Td>
                  <Td>{e.actor}</Td>
                  <Td>
                    <Badge tone={e.kind === "withdrawn" ? "warn" : "neutral"}>{kindText(e.kind)}</Badge>
                    <span className="ms-2">{e.summary}</span>
                    {e.detail && <div className="mt-0.5 text-xs text-fg-muted">{e.detail}</div>}
                  </Td>
                  <Td mono className="text-xs text-fg-subtle">
                    {e.hash.slice(0, 10)}
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
          <Pager {...paged.pager} noun={t("historyNoun")} />
        </>
      )}
    </Container>
  );
}
