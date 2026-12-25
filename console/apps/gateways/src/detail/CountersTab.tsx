import { formatNumber, useT } from "@openkaldera/app-sdk";
import type { GatewayReport } from "@openkaldera/sdk";
import { Container } from "@openkaldera/ui";
import { gatewaysMessages } from "../messages";
import { groupCounters } from "../model";

const GROUP_KEY = { received: "groupReceived", upload: "groupUpload", integrity: "groupIntegrity", other: "groupOther" } as const;

export function CountersTab({ r }: { r: GatewayReport }) {
  const t = useT(gatewaysMessages);
  const explain = (k: string): string | null => {
    const key = `c_${k}` as Parameters<typeof t>[0];
    const text = t(key);
    return text === `app.gateways.${key}` ? null : text;
  };
  return (
    <div className="grid gap-[var(--d-gap-l)] xl:grid-cols-3">
      {groupCounters(r.status.counters).map((g) => (
        <Container key={g.key} title={t(GROUP_KEY[g.key as keyof typeof GROUP_KEY])}>
          <dl className="flex flex-col gap-[var(--d-gap-s)]">
            {g.items.map(([k, value]) => (
              <div key={k} className="flex items-start justify-between gap-[var(--d-gap-s)]">
                <dt className="min-w-0">
                  <span className="block text-sm text-fg">{explain(k) ?? k}</span>
                  <span className="font-mono text-xs text-fg-muted">{k}</span>
                </dt>
                <dd className={`text-end font-semibold tabular-nums ${value > 0 && (k === "upload_failures" || k === "blocks_lost" || k === "decode_errors") ? "text-bad" : "text-fg"}`}>{formatNumber(value)}</dd>
              </div>
            ))}
          </dl>
        </Container>
      ))}
    </div>
  );
}
