import { useContext, useId, useState } from "react";
import { BarChart3, Download, ExternalLink, History, ListOrdered, Loader2, MapPinned, Table2 } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { Link } from "react-router";
import { formatNumber, ShellContext, useT } from "@openkaldera/app-sdk";
import { ApiError } from "@openkaldera/sdk";
import { Button, CopyButton, FigureButton } from "@openkaldera/ui";
import type { Block, BlockDataNow, BlockRows, ChartBlock, Column, EventListBlock, MapBlock, TableBlock } from "../../contract_gen";
import { downloadBlockCsv, useBlockData } from "../../api";
import { assistantMessages } from "../../messages";
import { consoleRoute } from "../Answer";
import { autoSummary, ChartView, markersText } from "./ChartView";
import { EventListView } from "./EventListView";
import { MapView } from "./MapView";
import { chartColumns, timeText, toTsv } from "./rows";
import { RowsTable } from "./TableView";

export type ViewBlock = TableBlock | ChartBlock | EventListBlock | MapBlock;

const VIEW_KINDS = new Set<Block["kind"]>(["table", "chart", "event_list", "map"]);
export const isViewBlock = (b: Block): b is ViewBlock => VIEW_KINDS.has(b.kind);

const ICON: Record<ViewBlock["kind"], LucideIcon> = { table: Table2, chart: BarChart3, event_list: ListOrdered, map: MapPinned };

/** The app a console route belongs to, by the longest base path that holds it. */
export function useAppFor(route: string | null): string | null {
  const shell = useContext(ShellContext);
  if (!route) return null;
  const path = route.split(/[?#]/)[0]!;
  const apps = shell?.catalog?.apps ?? [];
  const hit = apps
    .filter((a) => a.basePath && (path === a.basePath || path.startsWith(`${a.basePath}/`)))
    .sort((a, b) => b.basePath.length - a.basePath.length)[0];
  return hit?.name ?? null;
}

/** The rows a map shows as a table: layer, name and position, then the other keys the rows carry. */
function mapTable(block: MapBlock, layers: BlockRows["layers"], t: ReturnType<typeof useT<keyof typeof assistantMessages.en>>) {
  const rows = block.layers.flatMap((l, i) => (layers?.[i] ?? []).map((r) => ({ layer: l.label || t(`layer_${l.layer}`), ...r })));
  const fixed = new Set(["layer", "lat", "lon"]);
  const extra = [...new Set(rows.flatMap((r) => Object.keys(r)))].filter((k) => !fixed.has(k));
  const label = (k: string) => (k === "name" ? t("colName") : k === "time" ? t("colTime") : k === "magnitude" ? t("colMagnitude") : k);
  const columns: Column[] = [
    { key: "layer", label: t("colLayer") },
    ...extra.map((k): Column => ({ key: k, label: label(k), format: k === "time" ? "time" : undefined })),
    { key: "lat", label: t("colLatitude"), format: "number" },
    { key: "lon", label: t("colLongitude"), format: "number" },
  ];
  return { rows, columns };
}

function problemKey(e: unknown) {
  const status = e instanceof ApiError ? e.status : -1;
  return status === 403 ? "blockForbidden" : status === 404 ? "blockGone" : status === 502 || status === 503 || status === 504 || status === 0 ? "blockUnreachable" : "blockFailed";
}

/**
 * A table, chart, event list or map from an answer, drawn from its rows: the streamed rows while the answer is live,
 * else the rows read again now. When they changed since the answer, a badge says so and the stored rows can be shown.
 */
export function BlockView({ block, conversation, rows }: { block: ViewBlock; conversation: string | null; rows?: BlockRows }) {
  const t = useT(assistantMessages);
  const id = useId();
  const q = useBlockData(conversation, block.id);
  const [stored, setStored] = useState(false);
  const [asTable, setAsTable] = useState(false);
  const [csv, setCsv] = useState<"idle" | "busy" | "failed">("idle");
  const now: BlockDataNow | undefined = q.data ?? (rows ? { ...rows, hash: block.hash ?? "", changed_since: null } : undefined);
  const changed = now?.changed_since && now.stored ? now.changed_since : null;
  const shown: BlockRows | undefined = changed && stored ? now!.stored! : now;
  const open = block.open ? consoleRoute(block.open) : null;
  const app = useAppFor(open);
  const Icon = ICON[block.kind];
  const kind = t(`kind_${block.kind}`);
  const title = block.title || kind;
  const data = shown?.data ?? [];

  const chart = block.kind === "chart" ? block : null;
  const summary = chart ? [chart.summary || (shown ? autoSummary(t, chart, data) : ""), markersText(t, shown?.markers ?? [])].filter(Boolean).join(" ") : "summary" in block ? (block.summary ?? "") : "";
  const tabular = block.kind === "table" || (block.kind === "chart" && asTable);
  const columns: Column[] = block.kind === "table" ? block.columns : chart ? chartColumns(chart, chart.chart === "bar" ? t("colCategory") : chart.chart === "scatter" ? t("colX") : t("colTime")) : [];
  const map = block.kind === "map" ? mapTable(block, shown?.layers, t) : null;

  const download = async () => {
    if (!conversation) return;
    setCsv("busy");
    try {
      await downloadBlockCsv(conversation, block.id, title);
      setCsv("idle");
    } catch {
      setCsv("failed");
    }
  };

  let body: React.ReactNode;
  if (!shown) {
    body = q.isError ? (
      <p role="alert" className="flex flex-wrap items-center gap-2 text-xs text-fg-muted">
        {t(problemKey(q.error))}
        {problemKey(q.error) !== "blockForbidden" && problemKey(q.error) !== "blockGone" && (
          <button type="button" onClick={() => void q.refetch()} className="rounded px-1 font-medium text-link hover:underline focus-visible:outline-2 focus-visible:outline-accent">
            {t("blockRetry")}
          </button>
        )}
      </p>
    ) : (
      <p role="status" className="flex items-center gap-1.5 text-xs text-fg-muted">
        <Loader2 aria-hidden className="size-3.5 animate-spin motion-reduce:animate-none" />
        {t("blockLoading")}
      </p>
    );
  } else if (block.kind !== "map" && data.length === 0) {
    body = <p className="text-xs text-fg-muted">{t("blockNoRows")}</p>;
  } else if (tabular) {
    body = <RowsTable label={title} columns={columns} rows={data} />;
  } else if (block.kind === "map" && asTable && map) {
    body = <RowsTable label={title} columns={map.columns} rows={map.rows} />;
  } else if (block.kind === "chart") {
    body = <ChartView block={block} rows={data} markers={shown.markers ?? []} label={title} />;
  } else if (block.kind === "event_list") {
    body = <EventListView rows={data} label={title} />;
  } else if (block.kind === "map") {
    body = <MapView block={block} layers={shown.layers ?? []} label={title} />;
  }

  const copyRows = tabular ? toTsv(columns, data) : block.kind === "map" && asTable && map ? toTsv(map.columns, map.rows) : null;
  const toggle = block.kind === "chart" || block.kind === "map";
  const count = block.kind === "map" ? (shown?.layers ?? []).reduce((n, l) => n + l.length, 0) : data.length;
  const note =
    shown?.truncated && shown.total > count
      ? block.kind === "chart" && !asTable
        ? t("thinnedOf", { shown: formatNumber(count), total: formatNumber(shown.total) })
        : t("showingOf", { shown: formatNumber(count), total: formatNumber(shown.total) })
      : null;

  return (
    <section aria-label={title === kind ? kind : `${kind}: ${title}`} aria-describedby={summary ? `${id}-summary` : undefined} data-density="compact" className="min-w-0 rounded-lg border border-line bg-surface px-3 py-2">
      <div className="flex flex-wrap items-start gap-x-2 gap-y-1">
        <Icon aria-hidden className="mt-0.5 size-4 shrink-0 text-fg-muted" />
        <div className="min-w-0 flex-1">
          <span className="text-sm font-semibold text-fg">
            {title}
          </span>
          {title !== kind && <span className="ms-2 text-xs text-fg-muted">{kind}</span>}
        </div>
        <div role="group" data-figure-actions aria-label={t("blockActions", { title })} className="flex flex-wrap items-center gap-1">
          {toggle && !asTable && <FigureButton title={title} />}
          {toggle && shown && (
            <Button size="sm" variant="ghost" aria-pressed={asTable} aria-label={t("showTableLabel", { title })} onClick={() => setAsTable((v) => !v)}>
              <Table2 aria-hidden className="size-3.5" />
              {t("showTable")}
            </Button>
          )}
          {copyRows !== null && <CopyButton text={copyRows} label={t("copyRowsLabel", { title })} variant="ghost" />}
          {copyRows !== null && conversation && (
            <Button size="sm" variant="ghost" aria-label={t("csvLabel", { title })} disabled={csv === "busy"} onClick={() => void download()}>
              <Download aria-hidden className="size-3.5" />
              {t("csv")}
            </Button>
          )}
          {open && (
            <Link to={open} className="flex items-center gap-1 rounded px-1 text-xs font-medium text-link hover:underline focus-visible:outline-2 focus-visible:outline-accent">
              {app ? t("openInNamed", { app }) : t("openInApp")}
              <ExternalLink aria-hidden className="size-3" />
            </Link>
          )}
        </div>
      </div>

      <div role="status" className="empty:hidden">
        {changed && (
          <p className="mt-1 flex flex-wrap items-center gap-2 rounded-md bg-warn-soft px-2 py-1 text-xs text-fg">
            <History aria-hidden className="size-3.5 text-warn" />
            <span className="font-medium">{stored ? `${t("changedSince", { time: timeText(changed) })} · ${t("storedShown")}` : t("changedSince", { time: timeText(changed) })}</span>
          </p>
        )}
      </div>
      {changed && (
        <button
          type="button"
          onClick={() => setStored((v) => !v)}
          className="mt-1 rounded px-1 text-xs font-medium text-link hover:underline focus-visible:outline-2 focus-visible:outline-accent"
        >
          {stored ? t("showCurrent") : t("showStored")}
        </button>
      )}

      {summary && (
        <p id={`${id}-summary`} className="mt-1 text-xs text-fg-muted">
          {summary}
        </p>
      )}
      <div className="mt-2 min-w-0">{body}</div>
      {note && <p className="mt-1 text-xs tabular-nums text-fg-muted">{note}</p>}
      {csv === "failed" && (
        <p role="alert" className="mt-1 text-xs text-bad">
          {t("csvFailed")}
        </p>
      )}
    </section>
  );
}
