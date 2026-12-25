import { useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { Download, Plus } from "lucide-react";
import { buttonClass, Button, Container, DataTable, ErrorState, Input, Loading, PageHeader, Select, useNow, type Column } from "@openkaldera/ui";
import { useNotices, useVolcanoStates } from "../api/hooks";
import { useRegistryVolcanoes } from "../api/platform";
import { NOTICE_STATUSES, type Notice } from "../api/schemas";
import { COLOUR_CODES } from "../model/vona";
import { CodeChip } from "../shared/codes";
import { CodeTimeline } from "../shared/CodeTimeline";
import { DeliveryBar } from "../shared/DeliveryBar";
import { usePerms } from "../shared/perms";
import { fmt, useAT } from "../text";
import { ap } from "../shared/paths";
import { StatusBadge } from "./StatusBadge";

const DAY = 86_400_000;
const RANGES = [90, 365, 730] as const;

export function NoticesPage() {
  const t = useAT();
  const perms = usePerms();
  const now = useNow(60_000);
  const [params, setParams] = useSearchParams();
  const volcano = params.get("volcano") ?? "";
  const status = params.get("status") ?? "";
  const code = params.get("code") ?? "";
  const from = params.get("from") ?? "";
  const to = params.get("to") ?? "";
  const [range, setRange] = useState<(typeof RANGES)[number]>(365);
  const q = useNotices({ volcano, status, code, from: from ? new Date(`${from}T00:00:00Z`).toISOString() : undefined, to: to ? new Date(Date.parse(`${to}T00:00:00Z`) + DAY).toISOString() : undefined });
  const all = useNotices({});
  const states = useVolcanoStates();
  const vols = useRegistryVolcanoes();

  const setParam = (k: string, v: string) => {
    const next = new URLSearchParams(params);
    if (v) next.set(k, v);
    else next.delete(k);
    setParams(next, { replace: true });
  };

  const columns = useMemo<Column<Notice>[]>(
    () => [
      {
        id: "number",
        header: t("colNumber"),
        sortValue: (n) => Date.parse(n.issued_at ?? n.updated_at),
        cell: (n) => (
          <Link to={ap(n.status === "draft" ? `compose/${n.id}` : `notices/${n.id}`)} className="font-medium text-link hover:underline">
            {n.number ?? t("unnumbered")}
            {n.status_indicator ? ` · ${n.status_indicator}` : ""}
          </Link>
        ),
      },
      { id: "volcano", header: t("colVolcano"), sortValue: (n) => n.volcano_name, cell: (n) => n.volcano_name || n.volcano },
      {
        id: "code",
        header: t("colCode"),
        sortValue: (n) => n.current_code,
        cell: (n) => (
          <span className="inline-flex items-center gap-1.5">
            {n.previous_code && n.previous_code !== n.current_code && (
              <>
                <CodeChip code={n.previous_code} />
                <span aria-hidden className="text-fg-muted">→</span>
              </>
            )}
            <CodeChip code={n.current_code} />
          </span>
        ),
      },
      { id: "activity", header: t("colActivity"), sortValue: (n) => n.activity, cell: (n) => t(`act_${n.activity}`) },
      { id: "status", header: t("colStatus"), sortValue: (n) => n.status, cell: (n) => <StatusBadge notice={n} /> },
      { id: "issued", header: t("colIssued"), sortValue: (n) => Date.parse(n.issued_at ?? n.updated_at), cell: (n) => (n.issued_at ? fmt.utc(n.issued_at) : <span className="text-fg-muted">{t("notIssued")}</span>) },
      { id: "delivery", header: t("colDelivery"), cell: (n) => (n.delivery ? <span className="block w-24"><DeliveryBar totals={n.delivery} /></span> : <span className="text-fg-muted">—</span>) },
      { id: "people", header: t("colPeople"), cell: (n) => <span className="text-xs text-fg-muted">{[n.created_by, n.approved_by].filter(Boolean).join(" → ")}</span> },
    ],
    [t],
  );

  if (vols.isPending || states.isPending) return <Loading label={t("loading")} />;
  const error = vols.error ?? states.error;
  if (error) return <ErrorState error={error} onRetry={() => void (vols.refetch(), states.refetch())} />;
  const volcanoes = vols.data ?? [];
  const byId = new Map((states.data ?? []).map((s) => [s.volcano, s]));
  const items = q.data ?? [];

  const exportCsv = () => {
    const head = ["number", "indicator", "volcano", "status", "issued_utc", "previous_code", "current_code", "activity", "cloud", "delivered", "failed", "text"];
    const esc = (v: string) => `"${v.replace(/"/g, '""')}"`;
    const rows = items.map((n) => [n.number ?? "", n.status_indicator, n.volcano_name, n.status, n.issued_at ?? "", n.previous_code ?? "", n.current_code, n.activity, n.cloud_kind === "height" ? String(n.cloud_height_m ?? "") : n.cloud_kind, String(n.delivery?.delivered ?? ""), String(n.delivery?.failed ?? ""), n.text ?? ""].map(esc).join(","));
    const blob = new Blob([[head.join(","), ...rows].join("\n")], { type: "text/csv" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `vona-${new Date(now).toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  return (
    <>
      <PageHeader
        title={t("noticesTitle")}
        description={t("noticesDescription")}
        actions={
          perms.can("aviation.notices.create") && (
            <Link to={ap("compose")} className={buttonClass("primary")}>
              <Plus aria-hidden className="size-4" />
              {t("composeVona")}
            </Link>
          )
        }
      />
      <Container
        title={t("timelineTitle")}
        description={t("timelineDescription", { days: range })}
        className="mb-4"
        actions={<Select width="auto" aria-label={t("timelineRange")} value={String(range)} onChange={(e) => setRange(Number(e.target.value) as (typeof RANGES)[number])} options={RANGES.map((d) => ({ value: String(d), label: t("lastDays", { days: d }) }))} />}
      >
        <CodeTimeline
          from={now - range * DAY}
          to={now}
          linkTo={(id) => ap(`notices/${id}`)}
          lanes={volcanoes.map((v) => ({
            key: v.id,
            label: v.display_name,
            history: byId.get(v.id)?.history ?? [],
            ticks: (all.data ?? []).filter((n) => n.volcano === v.id && n.status === "sent").map((n) => ({ at: n.sent_at!, id: n.id, label: t("tickLabel", { number: n.number ?? "", code: t(`code_${n.current_code}`) }), test: !!n.status_indicator })),
          }))}
        />
      </Container>
      <div className="mb-3 grid grid-cols-1 gap-3 rounded-xl border border-line bg-surface p-4 shadow-card sm:grid-cols-2 lg:grid-cols-5">
        <Select aria-label={t("filterVolcano")} value={volcano} onChange={(e) => setParam("volcano", e.target.value)} options={[{ value: "", label: t("allVolcanoes") }, ...volcanoes.map((v) => ({ value: v.id, label: v.display_name }))]} />
        <Select aria-label={t("filterStatus")} value={status} onChange={(e) => setParam("status", e.target.value)} options={[{ value: "", label: t("allStatuses") }, ...NOTICE_STATUSES.map((s) => ({ value: s, label: t(`status_${s}`) }))]} />
        <Select aria-label={t("filterCode")} value={code} onChange={(e) => setParam("code", e.target.value)} options={[{ value: "", label: t("allCodes") }, ...COLOUR_CODES.map((c) => ({ value: c, label: t(`code_${c}`) }))]} />
        <Input type="date" aria-label={t("filterFrom")} value={from} onChange={(e) => setParam("from", e.target.value)} />
        <Input type="date" aria-label={t("filterTo")} value={to} onChange={(e) => setParam("to", e.target.value)} />
      </div>
      {q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : (
        <DataTable
          label={t("noticesTitle")}
          title={t("noticesTable")}
          items={items}
          columns={columns}
          trackBy={(n) => n.id}
          loading={q.isPending}
          loadingText={t("loading")}
          filterPlaceholder={t("searchNotices")}
          filterValue={(n) => [n.number, n.volcano_name, n.remarks, n.text, n.created_by, n.approved_by].filter(Boolean).join(" ")}
          defaultSort={{ columnId: "issued", descending: true }}
          actions={
            <Button size="sm" onClick={exportCsv} disabled={items.length === 0}>
              <Download aria-hidden className="size-4" />
              {t("exportCsv")}
            </Button>
          }
          empty={<p className="px-5 py-8 text-center text-sm text-fg-muted">{t("noMatching")}</p>}
        />
      )}
    </>
  );
}
