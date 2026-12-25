import clsx from "clsx";
import { Link } from "react-router";
import { formatNumber, useT } from "@openkaldera/app-sdk";
import { assistantMessages } from "../../messages";
import { num, timeText, type Row } from "./rows";

const STATUS_DOT: Record<string, string> = { final: "bg-ok", reviewed: "bg-ok", rejected: "bg-bad", preliminary: "bg-warn" };
const STATUSES = ["preliminary", "reviewed", "final", "rejected"] as const;

const str = (v: unknown) => (typeof v === "string" ? v : "");

/** Catalogue events as the picker lists them: type, time, duration, magnitude, depth and status, each opening the event. */
export function EventListView({ rows, label }: { rows: Row[]; label: string }) {
  const t = useT(assistantMessages);
  return (
    <ul aria-label={label} className="-mx-1 flex flex-col">
      {rows.map((r, i) => {
        const id = str(r.id) || String(r.id ?? "");
        const type = str(r.type) || "—";
        const time = timeText(r.time);
        const mag = num(r.magnitude);
        const depth = num(r["origin.depth"] ?? r.depth);
        const duration = num(r.duration_s);
        const status = str(r.evaluation_status);
        const known = (STATUSES as readonly string[]).includes(status);
        const body = (
          <>
            <span className="inline-flex h-5 min-w-9 items-center justify-center rounded-full bg-surface-2 px-1.5 text-xs font-bold text-fg">{type}</span>
            <span className="min-w-0 truncate font-mono text-xs tabular-nums text-fg">{time}</span>
            <span className="text-xs tabular-nums text-fg-subtle">{duration !== null ? `${formatNumber(duration, { maximumFractionDigits: 1 })} s` : ""}</span>
            <span className="text-xs tabular-nums text-fg-muted">{mag !== null ? `${str(r.magnitude_type) || "M"} ${formatNumber(mag, { minimumFractionDigits: 1, maximumFractionDigits: 1 })}` : ""}</span>
            <span className="text-xs tabular-nums text-fg-subtle">{depth !== null ? t("eventDepth", { depth: formatNumber(depth, { maximumFractionDigits: 1 }) }) : ""}</span>
            <span className="inline-flex w-2 items-center" title={known ? t(`eventStatus_${status as (typeof STATUSES)[number]}`) : status || undefined}>
              {status && <span aria-hidden className={clsx("size-2 rounded-full", STATUS_DOT[status] ?? "bg-accent")} />}
              {status && <span className="sr-only">{known ? t(`eventStatus_${status as (typeof STATUSES)[number]}`) : status}</span>}
            </span>
          </>
        );
        const row = "grid min-h-6 w-full grid-cols-[auto_minmax(0,1fr)_auto_auto_auto_auto] items-center gap-2 rounded px-1 text-start";
        return (
          <li key={id || i}>
            {id ? (
              <Link to={`/picker/events/${encodeURIComponent(id)}`} className={clsx(row, "hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-accent")}>
                {body}
              </Link>
            ) : (
              <div className={row}>{body}</div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
