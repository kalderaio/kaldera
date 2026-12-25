import { clsx } from "clsx";
import { Link } from "react-router";
import { AtSign, BellRing, CheckCheck, ClipboardCheck, FileText, MessageSquare, UserPlus, type LucideIcon } from "lucide-react";
import { useCurrentApp } from "@kalderaio/app-sdk";
import { Button, Container, EmptyState, ErrorState, Loading } from "@kalderaio/ui";
import { useMarkRead, useNotifications } from "../api/client";
import type { Notification } from "../api/schemas";
import { Avatar } from "../shared/bits";
import { PlannerPage } from "../shared/Frame";
import { fmt, usePT } from "../shared/text";
import { usePeople } from "../shared/usePlanner";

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
          <Button onClick={() => read.mutate(undefined)} loading={read.isPending}>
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
        <div className="flex flex-col gap-5">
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
  const read = useMarkRead();
  const base = useCurrentApp()?.basePath ?? "/planner";
  if (items.length === 0) return null;
  return (
    <Container title={title} flush>
      <ul className="divide-y divide-line">
        {items.map((n) => {
          const Icon = ICON[n.kind] ?? ClipboardCheck;
          const href = n.task_id
            ? `${base}/tasks/${encodeURIComponent(n.task_id)}`
            : n.plan_id && n.doc_id
              ? `${base}/plans/${encodeURIComponent(n.plan_id)}?tab=docs&doc=${encodeURIComponent(n.doc_id)}`
              : n.plan_id ? `${base}/plans/${encodeURIComponent(n.plan_id)}` : base;
          return (
            <li key={n.id}>
              <Link to={href} onClick={() => !n.read && read.mutate([n.id])} className={clsx("flex items-start gap-3 px-5 py-3 hover:bg-surface-2/60", !n.read && "bg-accent-soft/30")}>
                {n.by ? <Avatar email={n.by} size="md" /> : <span className="size-8" />}
                <span className="min-w-0 flex-1">
                  <span className="block text-sm text-fg">{t(`note_${noteKey(n.kind)}`, { who: people.nameOf(n.by), title: n.title })}</span>
                  <span className="mt-0.5 flex items-center gap-1.5 text-xs text-fg-muted">
                    <Icon aria-hidden className="size-3.5" />
                    <time dateTime={n.at} title={fmt.dateTime(n.at)}>{fmt.ago(n.at)}</time>
                  </span>
                </span>
                {!n.read && <span className="mt-2 size-2 shrink-0 rounded-full bg-accent"><span className="sr-only">{t("unreadMark")}</span></span>}
              </Link>
            </li>
          );
        })}
      </ul>
    </Container>
  );
}

const KINDS = ["mention", "comment", "assigned", "plan_submitted", "plan_approve", "plan_reject", "plan_start", "plan_complete", "plan_cancel", "plan_reopen", "doc_mention"] as const;
const noteKey = (k: string): (typeof KINDS)[number] | "other" => ((KINDS as readonly string[]).includes(k) ? (k as (typeof KINDS)[number]) : "other");
