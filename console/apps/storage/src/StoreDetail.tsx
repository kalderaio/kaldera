import { Link } from "react-router";
import { X } from "lucide-react";
import { formatNumber } from "@openkaldera/i18n";
import type { Store } from "@openkaldera/sdk";
import { Container, IconButton, Table, Td, Th } from "@openkaldera/ui";
import { ByteBars } from "./ByteBars";
import { compression, storeState } from "./model";
import { useStorageText } from "./text";

/** One store: what it added each day, and what it is made of (tables, networks, kinds or databases). */
export function StoreDetail({ s, onClose }: { s: Store; onClose: () => void }) {
  const x = useStorageText();
  const { t } = x;
  const st = storeState(s);
  const isCH = s.id === "clickhouse";
  const hasItems = s.parts.some((p) => p.items > 0);
  return (
    <Container
      title={x.name(s.id)}
      description={x.holds(s.id)}
      actions={
        <IconButton variant="ghost" size="md" icon={X} label={t("close")} onClick={onClose} />
      }
    >
      <div className="grid gap-6">
        <section>
          <h3 className="mb-2 text-sm font-semibold text-fg">{t("addedTitle")}</h3>
          {s.growth_per_day !== null || s.by_day.some((d) => d.bytes > 0) ? (
            <ByteBars label={t("addedTitle")} days={s.by_day} tone={st.status === "stopped" ? "bad" : st.status === "late" ? "warn" : "accent"} />
          ) : (
            <p className="text-sm text-fg-muted">{t("noGrowth")}</p>
          )}
          {isCH && <p className="mt-2 text-xs text-fg-muted">{t("estimatedNote")}</p>}
        </section>
        <section>
          <h3 className="mb-2 text-sm font-semibold text-fg">{t("partsTitle")}</h3>
          <Table label={t("partsTitle")}>
            <thead>
              <tr>
                <Th>{t("colName")}</Th>
                <Th align="right">{t("colSize")}</Th>
                <Th>{t("colShare")}</Th>
                {hasItems && <Th align="right">{t("colItems")}</Th>}
                {isCH && <Th align="right">{t("colCompression")}</Th>}
              </tr>
            </thead>
            <tbody>
              {s.parts.map((p) => {
                const share = s.bytes > 0 ? p.bytes / s.bytes : 0;
                const ratio = compression(p);
                return (
                  <tr key={p.name}>
                    <Td>
                      <span className={x.part(p.name) === p.name ? "font-mono text-sm" : "text-sm"}>{x.part(p.name)}</span>
                      {isCH && (
                        <span className="block max-w-[16rem] truncate text-xs text-fg-muted" title={p.ttl ?? undefined}>
                          {t("colRetention")}: {p.ttl ? p.ttl : t("keptForever")}
                        </span>
                      )}
                    </Td>
                    <Td align="right" className="whitespace-nowrap tabular-nums">
                      {x.bytes(p.bytes)}
                    </Td>
                    <Td>
                      <div className="flex items-center gap-2">
                        <div className="h-1.5 w-20 overflow-hidden rounded-full bg-surface-2" aria-hidden>
                          <div className="h-full rounded-full bg-accent" style={{ width: `${Math.max(2, 100 * share)}%` }} />
                        </div>
                        <span className="text-xs tabular-nums text-fg-muted">{x.pct(share)}</span>
                      </div>
                    </Td>
                    {hasItems && (
                      <Td align="right" className="tabular-nums text-fg-muted">
                        {formatNumber(p.items)}
                      </Td>
                    )}
                    {isCH && (
                      <Td align="right" className="tabular-nums text-fg-muted">
                        {ratio === null ? "—" : t("compressionRatio", { ratio: formatNumber(ratio, { maximumFractionDigits: 1 }) })}
                      </Td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </Table>
          {s.parts.some((p) => p.name.startsWith("camera-")) && (
            <Link to="/cameras/storage" className="mt-2 inline-block text-sm text-accent hover:underline">
              {t("cameraStorage")}
            </Link>
          )}
        </section>
      </div>
    </Container>
  );
}
