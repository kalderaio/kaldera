import { useState } from "react";
import { Link } from "react-router";
import { clsx } from "clsx";
import { ArrowUpRight, Search } from "lucide-react";
import { Drawer, EmptyState, inputClass, Pager, Select, usePaged } from "@openkaldera/ui";
import { CHANNEL_KINDS, RECIPIENT_STATUSES, type Exclusion, type Recipient } from "../api/schemas";
import { displayAddress } from "../model/address";
import { ChannelName, RecipientStatusBadge } from "../shared/ui";
import { fmt, useBT } from "../text";

export function RecipientsTable({ recipients, excluded }: { recipients: Recipient[]; excluded: Exclusion[] }) {
  const t = useBT();
  const [q, setQ] = useState("");
  const [channel, setChannel] = useState("");
  const [status, setStatus] = useState("");
  const [open, setOpen] = useState<Recipient | null>(null);
  const list = recipients
    .filter((r) => (!channel || r.channel === channel) && (!status || (status === "acknowledged" ? !!r.acknowledged_at : r.status === status)) && (!q.trim() || `${r.display_name} ${r.organisation_name} ${r.address}`.toLowerCase().includes(q.trim().toLowerCase())))
    .sort((a, b) => a.display_name.localeCompare(b.display_name) || a.channel.localeCompare(b.channel));
  const { rows, pager } = usePaged(list, `${q}|${channel}|${status}`, 25);
  return (
    <div className="flex flex-col gap-4">
      <section aria-label={t("recipientsTitle")} className="rounded-xl border border-line bg-surface shadow-card">
        <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-3">
          <div className="relative min-w-48 flex-1 md:max-w-sm">
            <Search aria-hidden className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-fg-subtle" />
            <input type="search" aria-label={t("searchRecipients")} placeholder={t("searchRecipients")} value={q} onChange={(e) => setQ(e.target.value)} className={clsx(inputClass, "ps-9")} />
          </div>
          <Select width="auto" aria-label={t("colChannel")} value={channel} onChange={(e) => setChannel(e.target.value)} options={[{ value: "", label: t("anyChannel") }, ...CHANNEL_KINDS.map((c) => ({ value: c, label: t(`ch_${c}`) }))]} />
          <Select
            width="auto"
            aria-label={t("statusLabel")}
            value={status}
            onChange={(e) => setStatus(e.target.value)}
            options={[{ value: "", label: t("anyStatus") }, ...RECIPIENT_STATUSES.map((s) => ({ value: s, label: t(`rs_${s}`) })), { value: "acknowledged", label: t("rs_acknowledged") }]}
          />
          <span className="text-sm tabular-nums text-fg-muted">{t("pageOf", { shown: list.length, total: recipients.length })}</span>
        </div>
        {list.length === 0 ? (
          <EmptyState title={t("noRecipients")} description={t("noRecipientsBody")} />
        ) : (
          <div className="overflow-x-auto">
            <table aria-label={t("recipientsTitle")} className="w-full border-collapse text-sm">
              <thead>
                <tr className="text-xs text-fg-muted">
                  {["colContact", "colChannel", "colAddress", "statusLabel", "colUpdated"].map((k) => (
                    <th key={k} scope="col" className="border-b border-line px-4 py-2.5 text-start font-semibold">
                      {t(k as "colContact")}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id} className="hover:bg-surface-2/60">
                    <td className="border-b border-line px-4 py-2.5">
                      <button type="button" onClick={() => setOpen(r)} className="text-start font-medium text-link hover:underline">
                        {r.display_name}
                      </button>
                      <div className="text-xs text-fg-muted">{r.organisation_name}</div>
                    </td>
                    <td className="border-b border-line px-4 py-2.5">
                      <ChannelName channel={r.channel} />
                      {r.fallback_of && <div className="text-xs text-fg-muted">{t("fallbackFrom", { channel: t(`ch_${r.fallback_of}`) })}</div>}
                    </td>
                    <td className="border-b border-line px-4 py-2.5 font-mono text-xs">{displayAddress(r.channel, r.address)}</td>
                    <td className="border-b border-line px-4 py-2.5">
                      <RecipientStatusBadge status={r.status} channel={r.channel} />
                      {r.status === "failed" && (
                        <div className="text-xs text-fg-muted">
                          {t(`fail_${r.reason as "unreachable"}`)} · {r.retryable ? t("retryable") : t("permanent")}
                        </div>
                      )}
                      {r.acknowledged_at && <div className="text-xs text-ok">{t("rs_acknowledged")}</div>}
                      {r.attempt > 1 && <div className="text-xs text-fg-muted">{t("attemptN", { n: r.attempt })}</div>}
                    </td>
                    <td className="whitespace-nowrap border-b border-line px-4 py-2.5 text-xs text-fg-muted">{r.updated_at ? fmt.dateTime(r.updated_at) : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {list.length > 0 && <Pager {...pager} noun={t("recipientsNoun")} />}
      </section>
      {excluded.length > 0 && (
        <details className="rounded-xl border border-line bg-surface shadow-card">
          <summary className="cursor-pointer px-5 py-3 text-sm font-medium text-fg">{t("excludedTitle", { count: excluded.length })}</summary>
          <ul className="divide-y divide-line border-t border-line">
            {excluded.map((x) => (
              <li key={`${x.channel}-${x.contact_id}`} className="flex flex-wrap items-center gap-3 px-5 py-2 text-sm">
                <Link to={`/broadcast/contacts/${x.contact_id}`} className="min-w-0 flex-1 truncate text-link hover:underline">
                  {x.display_name}
                </Link>
                <ChannelName channel={x.channel} className="text-xs" />
                <span className="text-xs text-fg-muted" title={t(`exd_${x.reason}`)}>
                  {t(`ex_${x.reason}`)}
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}
      <Drawer open={open !== null} onClose={() => setOpen(null)} title={open?.display_name ?? ""} description={open ? `${t(`ch_${open.channel}`)} · ${displayAddress(open.channel, open.address)}` : undefined}>
        {open && (
          <div className="flex flex-col gap-4">
            <RecipientStatusBadge status={open.status} channel={open.channel} />
            <ol className="relative flex flex-col gap-3 before:absolute before:inset-y-1 before:start-[5px] before:w-px before:bg-line">
              {open.events.map((e, i) => (
                <li key={i} className="relative flex gap-3 ps-0">
                  <span aria-hidden className={clsx("z-10 mt-1.5 size-[11px] shrink-0 rounded-full border-2 bg-surface", e.status === "failed" ? "border-bad" : e.status === "acknowledged" || e.status === "read" || e.status === "delivered" ? "border-ok" : "border-fg-subtle")} />
                  <div className="min-w-0 text-sm">
                    <div className="font-medium text-fg">
                      {e.status === "read" && open.channel === "email" ? t("rs_read_email") : t(`rs_${e.status as "sent"}`)}
                      {e.detail === "retry" && ` · ${t("evRetry")}`}
                      {e.detail === "fallback" && ` · ${t("evFallback")}`}
                    </div>
                    {e.status === "failed" && e.detail && <div className="text-xs text-bad">{t(`fail_${e.detail as "unreachable"}`)}</div>}
                    <time dateTime={e.at} className="text-xs text-fg-muted">
                      {fmt.dateTime(e.at)}
                    </time>
                  </div>
                </li>
              ))}
            </ol>
            <Link to={`/broadcast/contacts/${open.contact_id}`} className="inline-flex items-center gap-1 text-sm text-link hover:underline">
              <ArrowUpRight aria-hidden className="size-4" />
              {t("openContact")}
            </Link>
          </div>
        )}
      </Drawer>
    </div>
  );
}
