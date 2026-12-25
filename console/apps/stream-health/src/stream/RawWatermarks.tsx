/** The raw watermarks behind a stream's hops: last sample, arrival, latency and records at each. */
import { formatDateTime, formatNumber, useT } from "@openkaldera/app-sdk";
import { HOPS, useArchiveWatermarks, useGateways, useIngestWatermarks, type Hop } from "@openkaldera/sdk";
import { shortDuration, Table, Td, Th } from "@openkaldera/ui";
import { streamHealthMessages } from "../messages";
import { HOP_KEY } from "../shared/labels";

export function RawWatermarks({ sid }: { sid: string }) {
  const t = useT(streamHealthMessages);
  const ingest = useIngestWatermarks();
  const archive = useArchiveWatermarks();
  const gateways = useGateways();
  const gw = (gateways.data ?? []).flatMap((g) => g.status.streams).find((s) => s.sid === sid);
  const marks: Record<Hop, { last_end: string; last_arrival: string; latency_seconds: number; records: number } | undefined> = {
    gateway: gw,
    ingest: ingest.data?.find((s) => s.sid === sid),
    archive: archive.data?.streams.find((s) => s.sid === sid),
  };
  return (
    <details className="mt-[var(--d-gap)]">
      <summary className="cursor-pointer text-sm font-medium text-link focus-visible:outline-2 focus-visible:outline-accent">{t("raw")}</summary>
      <div className="mt-2">
        <Table label={t("raw")}>
          <thead>
            <tr>
              <Th>{t("rawHop")}</Th>
              <Th>{t("rawLastEnd")}</Th>
              <Th>{t("rawArrival")}</Th>
              <Th align="right">{t("rawLatency")}</Th>
              <Th align="right">{t("rawRecords")}</Th>
            </tr>
          </thead>
          <tbody>
            {HOPS.map((hop) => {
              const m = marks[hop];
              return (
                <tr key={hop}>
                  <Td className="font-medium">{t(HOP_KEY[hop])}</Td>
                  {m ? (
                    <>
                      <Td>{formatDateTime(m.last_end)}</Td>
                      <Td>{formatDateTime(m.last_arrival)}</Td>
                      <Td align="right">{shortDuration(Math.max(0, m.latency_seconds))}</Td>
                      <Td align="right">{formatNumber(m.records)}</Td>
                    </>
                  ) : (
                    <Td className="text-fg-muted">{t("notAtHop")}</Td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </Table>
      </div>
    </details>
  );
}
