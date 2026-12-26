import { useState } from "react";
import { Lock } from "lucide-react";
import { formatNumber, inputZone, useT } from "@openkaldera/app-sdk";
import { ApiError } from "@openkaldera/sdk";
import { Container, DailyBars, EmptyState, ErrorState, Field, Input, Loading, PageHeader, SegmentedControl, StatTile, Table, Td, Th } from "@openkaldera/ui";
import { useUsage } from "./api";
import type { UsageRow } from "./contract_gen";
import { assistantMessages } from "./messages";

const day = (d: Date) => d.toISOString().slice(0, 10);
type By = "day" | "person" | "model";

/** Every UTC day from `from` to `to`, with the tokens of that day (0 when none). */
export function dailyTokens(rows: UsageRow[], from: string, to: string): { day: string; start: number; count: number }[] {
  const by = new Map(rows.map((r) => [(r.day ?? "").slice(0, 10), r.input_tokens + r.output_tokens]));
  const out: { day: string; start: number; count: number }[] = [];
  for (let t = Date.parse(`${from}T00:00:00Z`), end = Date.parse(`${to}T00:00:00Z`); t <= end && out.length < 400; t += 86_400_000) {
    const d = day(new Date(t));
    out.push({ day: d, start: t, count: by.get(d) ?? 0 });
  }
  return out;
}

const cost = (v: number) => formatNumber(v, { style: "currency", currency: "USD", maximumFractionDigits: 2 });
const num = (v: number | undefined) => formatNumber(v ?? 0);

/** Owners see tokens, cost and tools by day, person or model; never what was asked. */
export function UsagePage() {
  const t = useT(assistantMessages);
  const [to, setTo] = useState(() => day(new Date()));
  const [from, setFrom] = useState(() => day(new Date(Date.now() - 29 * 86_400_000)));
  const [by, setBy] = useState<By>("day");
  const usage = useUsage(from, to, by);
  const header = <PageHeader title={t("usageTitle")} description={t("usageDescription")} />;
  if (usage.isError && usage.error instanceof ApiError && usage.error.status === 403)
    return (
      <>
        {header}
        <EmptyState headingLevel={2} icon={Lock} title={t("usageOwners")} description={t("usageOwnersHint")} />
      </>
    );
  const label = (r: UsageRow) => (by === "person" ? (r.person ?? "—") : by === "model" ? `${r.model ?? "—"}${r.provider ? ` · ${r.provider}` : ""}` : (r.day ?? "—").slice(0, 10));
  return (
    <>
      {header}
      <div className="mb-3 flex flex-wrap items-end gap-3">
        <Field label={inputZone("UTC").label(t("from"))}>
          <Input type="date" value={from} max={to} onChange={(e) => e.target.value && setFrom(e.target.value)} />
        </Field>
        <Field label={inputZone("UTC").label(t("to"))}>
          <Input type="date" value={to} min={from} onChange={(e) => e.target.value && setTo(e.target.value)} />
        </Field>
        <SegmentedControl<By>
          label={t("groupBy")}
          value={by}
          onChange={setBy}
          options={[
            { value: "day", label: t("byDay") },
            { value: "person", label: t("byPerson") },
            { value: "model", label: t("byModel") },
          ]}
        />
      </div>
      {usage.isPending ? (
        <Loading label={t("loading")} />
      ) : usage.isError ? (
        <ErrorState error={usage.error} onRetry={() => usage.refetch()} />
      ) : (
        <div className="flex flex-col gap-3">
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <StatTile label={t("turns")} value={num(usage.data.total.turns)} />
            <StatTile label={t("inputTokens")} value={num(usage.data.total.input_tokens)} hint={t("cacheRead", { n: num(usage.data.total.cache_read_tokens) })} />
            <StatTile label={t("outputTokens")} value={num(usage.data.total.output_tokens)} />
            <StatTile label={t("cost")} value={cost(usage.data.total.cost)} hint={t("toolCalls", { n: num(usage.data.total.tool_calls) })} />
          </div>
          {by === "day" && (
            <Container title={t("tokensPerDay")}>
              <DailyBars label={t("tokensPerDay")} days={dailyTokens(usage.data.rows, from, to)} />
            </Container>
          )}
          <Container title={t(by === "day" ? "byDay" : by === "person" ? "byPerson" : "byModel")} flush>
            {usage.data.rows.length === 0 ? (
              <p className="px-4 py-6 text-sm text-fg-muted">{t("noUsage")}</p>
            ) : (
              <Table label={t("usageTitle")}>
                <thead>
                  <tr>
                    <Th>{t(by === "day" ? "colDay" : by === "person" ? "colPerson" : "colModel")}</Th>
                    <Th align="right">{t("turns")}</Th>
                    <Th align="right">{t("toolCallsCol")}</Th>
                    <Th align="right">{t("inputTokens")}</Th>
                    <Th align="right">{t("outputTokens")}</Th>
                    <Th align="right">{t("cacheReadCol")}</Th>
                    <Th align="right">{t("cost")}</Th>
                  </tr>
                </thead>
                <tbody>
                  {usage.data.rows.map((r, i) => (
                    <tr key={i} className="border-b border-line last:border-0">
                      <Td>{label(r)}</Td>
                      <Td align="right">{num(r.turns)}</Td>
                      <Td align="right">{num(r.tool_calls)}</Td>
                      <Td align="right">{num(r.input_tokens)}</Td>
                      <Td align="right">{num(r.output_tokens)}</Td>
                      <Td align="right">{num(r.cache_read_tokens)}</Td>
                      <Td align="right">{cost(r.cost)}</Td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            )}
          </Container>
          <p className="text-xs text-fg-muted">{t("usageNever")}</p>
        </div>
      )}
    </>
  );
}
