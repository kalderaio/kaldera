import { useEffect, useState } from "react";
import clsx from "clsx";
import { MessageSquare, Pencil, Plus, Search, Trash2 } from "lucide-react";
import { Link, useNavigate, useParams } from "react-router";
import { formatRelative, useNotify, useT } from "@openkaldera/app-sdk";
import { useDebounced } from "@openkaldera/sdk";
import { Button, ConfirmDialog, Dialog, EmptyState, ErrorState, Field, IconButton, Input, Loading, usePageTitle } from "@openkaldera/ui";
import { useConversation, useConversations, useDelete, useRename } from "./api";
import type { Conversation } from "./contract_gen";
import { Chat } from "./chat/Chat";
import { forget } from "./live";
import { assistantMessages } from "./messages";

/** Conversations beside the open one: search, rename, delete, open; a new one starts with the first question. */
export function ConversationsPage() {
  const t = useT(assistantMessages);
  const notify = useNotify();
  const navigate = useNavigate();
  const { id = null } = useParams();
  const [q, setQ] = useState("");
  const query = useDebounced(q.trim(), 300);
  const list = useConversations(query);
  const open = useConversation(id);
  const rename = useRename();
  const del = useDelete();
  const [renaming, setRenaming] = useState<Conversation | null>(null);
  const [title, setTitle] = useState("");
  const [deleting, setDeleting] = useState<Conversation | null>(null);
  usePageTitle(open.data?.title ?? t("conversationsTitle"));
  useEffect(() => setTitle(renaming?.title ?? ""), [renaming]);

  const go = (cid: string | null) => navigate(cid ? `/assistant/c/${encodeURIComponent(cid)}` : "/assistant");

  return (
    <div className="grid min-h-0 grid-cols-1 gap-3 lg:h-[calc(100dvh-7rem)] lg:grid-cols-[18rem_minmax(0,1fr)]">
      <section aria-labelledby="conv-list" className="flex min-h-0 flex-col rounded-xl border border-line bg-surface">
        <div className="flex items-center justify-between gap-2 border-b border-line px-3 py-2">
          <h1 id="conv-list" className="text-base font-semibold text-fg">
            {t("conversationsTitle")}
          </h1>
          <Button size="sm" variant="primary" onClick={() => go(null)} disabled={!id}>
            <Plus aria-hidden className="size-4" />
            {t("newShort")}
          </Button>
        </div>
        <div className="border-b border-line px-3 py-2">
          <div className="relative">
            <Search aria-hidden className="pointer-events-none absolute start-2 top-1/2 size-4 -translate-y-1/2 text-fg-subtle" />
            <Input type="search" aria-label={t("search")} placeholder={t("search")} value={q} onChange={(e) => setQ(e.target.value)} className="ps-8" />
          </div>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto">
          {list.isPending ? (
            <Loading label={t("loading")} />
          ) : list.isError ? (
            <div className="p-3">
              <ErrorState error={list.error} onRetry={() => list.refetch()} />
            </div>
          ) : list.data.length === 0 ? (
            <p className="px-3 py-4 text-sm text-fg-muted">{query ? t("noMatches") : t("noConversations")}</p>
          ) : (
            <ul aria-label={t("conversationsTitle")} className="flex flex-col py-1">
              {list.data.map((c) => (
                <li key={c.id} className={clsx("group flex items-center gap-1 px-2", c.id === id && "bg-accent-soft")}>
                  <Link
                    to={`/assistant/c/${encodeURIComponent(c.id)}`}
                    aria-current={c.id === id ? "page" : undefined}
                    className="min-w-0 flex-1 rounded px-1 py-1.5 focus-visible:outline-2 focus-visible:outline-accent"
                  >
                    <span className="block truncate text-sm text-fg">{c.title}</span>
                    <span className="block truncate text-xs text-fg-muted">
                      {formatRelative(c.updated_at)}
                      {c.app && ` · ${c.app}`}
                    </span>
                  </Link>
                  <IconButton icon={Pencil} label={t("renameOne", { title: c.title })} onClick={() => setRenaming(c)} />
                  <IconButton icon={Trash2} label={t("deleteOne", { title: c.title })} onClick={() => setDeleting(c)} />
                </li>
              ))}
            </ul>
          )}
        </div>
        <p className="border-t border-line px-3 py-2 text-xs text-fg-muted">{t("retentionNote")}</p>
      </section>

      <section aria-labelledby="conv-open" className="flex min-h-[32rem] flex-col rounded-xl border border-line bg-surface lg:min-h-0">
        <div className="flex items-center gap-2 border-b border-line px-4 py-2">
          <MessageSquare aria-hidden className="size-4 shrink-0 text-fg-muted" />
          <h2 id="conv-open" className="min-w-0 flex-1 truncate text-sm font-semibold text-fg">
            {id ? (open.data?.title ?? t("loading")) : t("newConversation")}
          </h2>
          {open.data?.expires_at && <span className="text-xs text-fg-muted">{t("expires", { when: formatRelative(open.data.expires_at) })}</span>}
        </div>
        {id && open.isError ? (
          <div className="p-4">
            <EmptyState headingLevel={3} title={t("notFound")} description={t("notFoundHint")} />
          </div>
        ) : (
          <Chat key={id ?? "new"} conversation={id} onConversation={(cid) => go(cid)} app="assistant" />
        )}
      </section>

      <Dialog
        open={!!renaming}
        title={t("rename")}
        onClose={() => setRenaming(null)}
        size="sm"
        footer={
          <>
            <Button variant="ghost" onClick={() => setRenaming(null)}>
              {t("cancel")}
            </Button>
            <Button
              variant="primary"
              loading={rename.isPending}
              disabled={!title.trim() || title.trim() === renaming?.title}
              onClick={() =>
                renaming &&
                rename.mutate(
                  { id: renaming.id, title: title.trim() },
                  { onSuccess: () => setRenaming(null), onError: (e) => notify({ type: "error", header: t("renameFailed"), content: e.message }) },
                )
              }
            >
              {t("save")}
            </Button>
          </>
        }
      >
        <Field label={t("titleField")}>
          <Input value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} />
        </Field>
      </Dialog>
      <ConfirmDialog
        open={!!deleting}
        title={t("deleteTitle")}
        description={t("deleteBody", { title: deleting?.title ?? "" })}
        confirmLabel={t("delete")}
        cancelLabel={t("cancel")}
        busy={del.isPending}
        error={del.error}
        onCancel={() => setDeleting(null)}
        onConfirm={() =>
          deleting &&
          del.mutate(deleting.id, {
            onSuccess: () => {
              forget(deleting.id);
              if (deleting.id === id) go(null);
              setDeleting(null);
            },
          })
        }
      />
    </div>
  );
}
