import { Link, useSearchParams } from "react-router";
import { clsx } from "clsx";
import { Ban, CheckCheck, HelpCircle, Inbox, MessageSquare, type LucideIcon } from "lucide-react";
import { useNotify } from "@openkaldera/app-sdk";
import { Button, EmptyState, ErrorState, errorSummary, Loading, PageHeader, Pager, Select, usePaged } from "@openkaldera/ui";
import { useHandleReply, useReplies } from "../api/hooks";
import { REPLY_KINDS, type Reply, type ReplyKind } from "../api/schemas";
import { usePerms } from "../shared/perms";
import { Avatar, CHANNEL_HUE, CHANNEL_ICON } from "../shared/ui";
import { fmt, useBT } from "../text";

const KIND: Record<ReplyKind, { icon: LucideIcon; cls: string }> = {
  ack: { icon: CheckCheck, cls: "text-ok" },
  stop: { icon: Ban, cls: "text-bad" },
  question: { icon: HelpCircle, cls: "text-info" },
  other: { icon: MessageSquare, cls: "text-fg-muted" },
};

export function InboxPage() {
  const t = useBT();
  const replies = useReplies();
  const [params, setParams] = useSearchParams();
  const kind = (params.get("kind") ?? "") as ReplyKind | "";
  const show = params.get("show") ?? "open";
  const all = replies.data ?? [];
  const list = all.filter((r) => (!kind || r.kind === kind) && (show === "all" || !r.handled));
  const { rows, pager } = usePaged(list, `${kind}|${show}`, 25);
  const set = (k: string, v: string) =>
    setParams(
      (p) => {
        const n = new URLSearchParams(p);
        if (v) n.set(k, v);
        else n.delete(k);
        return n;
      },
      { replace: true },
    );
  return (
    <>
      <PageHeader title={t("inboxTitle")} description={t("inboxDescription")} />
      {replies.isPending ? (
        <Loading />
      ) : replies.isError ? (
        <ErrorState error={replies.error} onRetry={() => replies.refetch()} />
      ) : (
        <div className="flex flex-col gap-6">
          <ul aria-label={t("repliesByKind")} className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {REPLY_KINDS.map((k) => {
              const K = KIND[k];
              const n = all.filter((r) => r.kind === k).length;
              const open = all.filter((r) => r.kind === k && !r.handled).length;
              const on = kind === k;
              return (
                <li key={k}>
                  <button
                    type="button"
                    aria-pressed={on}
                    onClick={() => set("kind", on ? "" : k)}
                    className={clsx("flex w-full flex-col gap-1 rounded-xl border p-3 text-start shadow-card", on ? "border-accent bg-accent-soft" : "border-line bg-surface hover:bg-surface-2")}
                  >
                    <span className="inline-flex items-center gap-1.5 text-sm font-medium text-fg">
                      <K.icon aria-hidden className={clsx("size-4", K.cls)} />
                      {t(`rk_${k}`)}
                    </span>
                    <span className="type-figure text-2xl text-fg">{fmt.num(n)}</span>
                    <span className="text-xs text-fg-muted">{open ? t("openN", { count: open }) : t("allHandled")}</span>
                  </button>
                </li>
              );
            })}
          </ul>
          <section aria-label={t("inboxTitle")} className="rounded-xl border border-line bg-surface shadow-card">
            <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-3">
              <Select
                width="auto"
                aria-label={t("showReplies")}
                value={show}
                onChange={(e) => set("show", e.target.value === "open" ? "" : e.target.value)}
                options={[
                  { value: "open", label: t("showOpen") },
                  { value: "all", label: t("showAll") },
                ]}
              />
              <span className="text-sm tabular-nums text-fg-muted">{t("pageOf", { shown: list.length, total: all.length })}</span>
            </div>
            {list.length === 0 ? (
              <EmptyState icon={Inbox} tone={all.length ? "ok" : "neutral"} title={all.length ? t("inboxClear") : t("noReplies")} description={all.length ? t("inboxClearBody") : t("noRepliesBody")} />
            ) : (
              <ul className="divide-y divide-line">
                {rows.map((r) => (
                  <ReplyRow key={r.id} r={r} />
                ))}
              </ul>
            )}
            {list.length > 0 && <Pager {...pager} noun={t("repliesNoun")} />}
          </section>
        </div>
      )}
    </>
  );
}

function ReplyRow({ r }: { r: Reply }) {
  const t = useBT();
  const perms = usePerms();
  const notify = useNotify();
  const handle = useHandleReply();
  const K = KIND[r.kind];
  const Ch = CHANNEL_ICON[r.channel];
  return (
    <li className={clsx("flex flex-wrap items-start gap-3 px-4 py-3", r.handled && "opacity-70")}>
      <Avatar name={r.display_name || "?"} size="sm" />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
          <Link to={`/broadcast/contacts/${r.contact_id}`} className="font-medium text-link hover:underline">
            {r.display_name || t("unknownPerson")}
          </Link>
          <span className="inline-flex items-center gap-1 text-xs text-fg-muted">
            <Ch aria-hidden className="size-3.5" style={{ color: CHANNEL_HUE[r.channel] }} />
            {t(`ch_${r.channel}`)}
          </span>
          <span className={clsx("inline-flex items-center gap-1 text-xs font-medium", K.cls)}>
            <K.icon aria-hidden className="size-3.5" />
            {t(`rk_${r.kind}`)}
          </span>
          <time dateTime={r.received_at} className="text-xs text-fg-muted">
            {fmt.dateTime(r.received_at)}
          </time>
        </div>
        <p className="mt-1 rounded-lg bg-surface-2 px-3 py-1.5 text-sm text-fg">{r.text}</p>
        <p className="mt-1 text-xs text-fg-muted">
          {t("inReplyTo")}{" "}
          <Link to={`/broadcast/broadcasts/${r.broadcast_id}`} className="text-link hover:underline">
            {r.broadcast_title}
          </Link>
          {r.kind === "stop" && ` · ${t("stopApplied", { channel: t(`ch_${r.channel}`) })}`}
          {r.handled && r.handled_by && ` · ${t("handledBy", { who: r.handled_by })}`}
        </p>
      </div>
      {perms.can("broadcast.messages.create") && (
        <Button size="sm" variant={r.handled ? "ghost" : "secondary"} loading={handle.isPending} onClick={() => handle.mutate({ id: r.id, handled: !r.handled }, { onError: (e) => notify({ type: "error", header: errorSummary(e) }) })}>
          {r.handled ? t("reopen") : t("markHandled")}
        </Button>
      )}
    </li>
  );
}
