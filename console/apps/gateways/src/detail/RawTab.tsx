import { useT } from "@openkaldera/app-sdk";
import type { GatewayReport } from "@openkaldera/sdk";
import { Container, CopyButton } from "@openkaldera/ui";
import { gatewaysMessages } from "../messages";

export function RawTab({ r }: { r: GatewayReport }) {
  const t = useT(gatewaysMessages);
  const json = JSON.stringify(r, null, 2);
  return (
    <Container title={t("raw")} description={t("rawDescription")} actions={<CopyButton text={json} />}>
      <pre tabIndex={0} aria-label={t("raw")} className="max-h-[70vh] overflow-auto rounded-lg bg-surface-2 p-[min(0.75rem,var(--d-pad))] font-mono text-xs text-fg focus-visible:outline-2 focus-visible:outline-accent">
        {json}
      </pre>
    </Container>
  );
}
