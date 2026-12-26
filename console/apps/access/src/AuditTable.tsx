import { useT } from "@openkaldera/app-sdk";
import { AuditAction, auditName } from "@openkaldera/sdk";
import { Table, Td, Th, When } from "@openkaldera/ui";
import { accessMessages } from "./messages";
import type { AuditEvent } from "./model";

export function AuditTable({ events }: { events: AuditEvent[] }) {
  const t = useT(accessMessages);
  return (
    <Table label={t("auditLog")}>
      <thead>
        <tr>
          <Th>{t("when")}</Th>
          <Th>{t("actor")}</Th>
          <Th>{t("action")}</Th>
          <Th>{t("target")}</Th>
          <Th>{t("detail")}</Th>
        </tr>
      </thead>
      <tbody>
        {events.map((e, i) => (
          <tr key={`${e.at}-${i}`}>
            <Td>
              <When at={e.at} />
            </Td>
            <Td>
              <span title={e.actor}>{auditName(e.actor)}</span>
              {e.via && <span className="type-caption block">{t("viaService", { service: auditName(e.via) })}</span>}
            </Td>
            <Td>
              <AuditAction action={e.action} />
            </Td>
            <Td mono><span title={e.target}>{auditName(e.target)}</span></Td>
            <Td mono className="text-fg-muted">
              {e.detail || "—"}
            </Td>
          </tr>
        ))}
      </tbody>
    </Table>
  );
}
