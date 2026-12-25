import { useMemo, useRef, useState } from "react";
import { Link } from "react-router";
import { ArrowDown, ArrowUp, ArrowUpDown } from "lucide-react";
import { formatDateTime, formatNumber, useT } from "@openkaldera/app-sdk";
import { parseSid, type GatewayReport } from "@openkaldera/sdk";
import { ageSeconds, ageText, Container, countStates, inputClass, shortDuration, StatusBadge, Td, useVirtualList, type Freshness } from "@openkaldera/ui";
import { gatewaysMessages } from "../messages";
import { streamStates } from "../model";

type SortKey = "sid" | "state" | "age" | "latency" | "records";
const STATE_RANK: Record<Freshness, number> = { stopped: 0, late: 1, unknown: 2, ok: 3 };
const ROW_H = 37;

/** All of a gateway's streams: searchable, sortable, and windowed past 200 rows. */
export function StreamsTab({ r, now }: { r: GatewayReport; now: number }) {
  const t = useT(gatewaysMessages);
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<{ key: SortKey; desc: boolean }>({ key: "state", desc: false });
  const scroller = useRef<HTMLDivElement>(null);
  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = streamStates(r, now).filter(({ s }) => q === "" || s.sid.toLowerCase().includes(q) || (parseSid(s.sid)?.code.toLowerCase().includes(q) ?? false));
    const val = (x: (typeof list)[number]): number | string =>
      sort.key === "sid" ? x.s.sid : sort.key === "state" ? STATE_RANK[x.state] : sort.key === "age" ? -(ageSeconds(x.s.last_arrival, now) ?? Infinity) : sort.key === "latency" ? x.s.latency_seconds : x.s.records;
    return list.sort((a, b) => {
      const va = val(a);
      const vb = val(b);
      const c = typeof va === "string" ? va.localeCompare(String(vb)) : va - (vb as number);
      return (sort.desc ? -c : c) || a.s.sid.localeCompare(b.s.sid);
    });
  }, [r, now, query, sort]);
  const v = useVirtualList({ count: rows.length, rowHeight: ROW_H, scroller });
  const head = (key: SortKey, label: string, align?: "right") => {
    const active = sort.key === key;
    return (
      <th scope="col" aria-sort={active ? (sort.desc ? "descending" : "ascending") : undefined} className={`border-b border-line px-[min(1rem,var(--d-pad))] py-2.5 text-xs font-semibold text-fg-muted ${align === "right" ? "text-end" : "text-start"}`}>
        <button type="button" aria-label={t("sortBy", { column: label })} onClick={() => setSort(active ? { key, desc: !sort.desc } : { key, desc: false })} className="inline-flex items-center gap-1 rounded hover:text-fg focus-visible:outline-2 focus-visible:outline-accent">
          {label}
          {active ? sort.desc ? <ArrowDown aria-hidden className="size-3.5" /> : <ArrowUp aria-hidden className="size-3.5" /> : <ArrowUpDown aria-hidden className="size-3.5 opacity-50" />}
        </button>
      </th>
    );
  };
  return (
    <Container title={t("tabStreams")} flush>
      <div className="border-b border-line p-[min(1rem,var(--d-pad))]">
        <label className="flex max-w-sm flex-col gap-1.5 text-sm">
          <span className="font-medium text-fg">{t("search")}</span>
          <input type="search" className={inputClass} value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t("searchPlaceholder")} />
        </label>
      </div>
      <div ref={scroller} className={v.virtual ? "max-h-[70vh] overflow-y-auto" : "overflow-x-auto"}>
        <table aria-label={t("tabStreams")} aria-rowcount={rows.length + 1} className="w-full border-collapse text-sm">
          <thead className="sticky top-0 bg-surface">
            <tr aria-rowindex={1}>
              {head("sid", t("colStream"))}
              {head("state", t("colState"))}
              {head("age", t("colArrival"))}
              {head("latency", t("colLatency"), "right")}
              {head("records", t("colRecords"), "right")}
            </tr>
          </thead>
          <tbody>
            {v.virtual && v.offset > 0 && <tr aria-hidden style={{ height: v.offset }} />}
            {rows.slice(v.start, v.end).map(({ s, state }, k) => {
              const code = parseSid(s.sid)?.code;
              return (
                <tr key={s.sid} aria-rowindex={v.start + k + 2} style={{ height: ROW_H }} className="hover:bg-surface-2/60">
                  <Td mono>
                    {code ? (
                      <Link to={`/live?ch=${encodeURIComponent(code)}`} aria-label={t("watchLive", { sid: s.sid })} className="text-link hover:underline">
                        {s.sid}
                      </Link>
                    ) : (
                      s.sid
                    )}
                  </Td>
                  <Td>
                    <StatusBadge status={state} />
                  </Td>
                  <Td>
                    <span title={formatDateTime(s.last_arrival)}>{t("reportAge", { time: shortDuration(ageSeconds(s.last_arrival, now) ?? 0) })}</span>
                  </Td>
                  <Td align="right">{ageText(Math.max(0, s.latency_seconds), "ok")}</Td>
                  <Td align="right">{formatNumber(s.records)}</Td>
                </tr>
              );
            })}
            {v.virtual && v.totalHeight - v.offset - (v.end - v.start) * ROW_H > 0 && <tr aria-hidden style={{ height: v.totalHeight - v.offset - (v.end - v.start) * ROW_H }} />}
          </tbody>
        </table>
      </div>
      <StreamsFooter states={rows.map((x) => x.state)} />
    </Container>
  );
}

function StreamsFooter({ states }: { states: Freshness[] }) {
  const t = useT(gatewaysMessages);
  const c = countStates(states);
  return <p className="border-t border-line px-[var(--d-pad)] py-2.5 text-xs text-fg-muted">{t("tileStreamsHint", { fresh: c.ok, late: c.late, stale: c.stopped })}</p>;
}
