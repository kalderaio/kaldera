import { clsx } from "clsx";
import { AtSign, BellRing, CheckCheck, ClipboardCheck, FileText, MessageSquare, UserPlus, type LucideIcon } from "lucide-react";
import { Button, Container, EmptyState, ErrorState, Loading } from "@openkaldera/ui";
import { useMarkRead, useNotifications } from "../api/client";
import type { Notification } from "../api/schemas";
import { Avatar } from "../shared/bits";
import { PlannerPage } from "../shared/Frame";
import { fmt, usePT } from "../shared/text";
import { usePeople } from "../shared/usePlanner";
import { NoteLink, noteText } from "./note";

const ICON: Record<string, LucideIcon> = { mention: AtSign, comment: MessageSquare, assigned: UserPlus, doc_mention: FileText };

export function InboxPage() {
  const t = usePT();
  const q = useNotifications();
  const read = useMarkRead();
  return (
    <PlannerPage
      title={t("inboxTitle")}
      description={t("inboxDescription")}
      actions={
        q.data && q.data.unread > 0 ? (
          <Button size="sm" onClick={() => read.mutate(undefined)} loading={read.isPending}>
            <CheckCheck aria-hidden className="size-4" />
            {t("markAllRead")}
          </Button>
        ) : undefined
      }
    >
      {q.isPending ? (
        <Loading />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : q.data.notifications.length === 0 ? (
        <EmptyState headingLevel={2} icon={BellRing} title={t("inboxEmptyTitle")} description={t("inboxEmptyBody")} />
      ) : (
        <div className="flex max-w-4xl flex-col gap-3">
          <Group title={t("unread", { count: q.data.unread })} items={q.data.notifications.filter((n) => !n.read)} />
          <Group title={t("earlier")} items={q.data.notifications.filter((n) => n.read)} />
        </div>
      )}
    </PlannerPage>
  );
}

function Group({ title, items }: { title: string; items: Notification[] }) {
  const t = usePT();
  const people = usePeople();
  if (items.length === 0) return null;
  return (
    <Container title={title} flush>
      <ul className="divide-y divide-line">
        {items.map((n) => {
          const Icon = ICON[n.kind] ?? ClipboardCheck;
          return (
            <li key={n.id}>
              <NoteLink note={n} className={clsx("flex items-start gap-3 px-4 py-2 hover:bg-surface-2/60", !n.read && "bg-accent-soft/30")}>
                {n.by ? <Avatar email={n.by} size="md" /> : <span className="size-8" />}
                <span className="min-w-0 flex-1">
                  <span className="block text-sm text-fg">{noteText(t, n, people.nameOf)}</span>
                  <span className="mt-0.5 flex items-center gap-1.5 text-xs text-fg-muted">
                    <Icon aria-hidden className="size-3.5" />
                    <time dateTime={n.at} title={fmt.dateTime(n.at)}>{fmt.ago(n.at)}</time>
                  </span>
                </span>
                {!n.read && <span className="mt-2 size-2 shrink-0 rounded-full bg-accent"><span className="sr-only">{t("unreadMark")}</span></span>}
              </NoteLink>
            </li>
          );
        })}
      </ul>
    </Container>
  );
}

