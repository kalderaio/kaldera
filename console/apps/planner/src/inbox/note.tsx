import type { ReactNode } from "react";
import { Link } from "react-router";
import { useCurrentApp } from "@openkaldera/app-sdk";
import { useMarkRead } from "../api/client";
import type { Notification } from "../api/schemas";
import { TaskLink } from "../shared/taskActions";
import type { PT } from "../shared/text";

const KINDS = ["mention", "comment", "assigned", "plan_submitted", "plan_approve", "plan_reject", "plan_start", "plan_complete", "plan_cancel", "plan_reopen", "doc_mention"] as const;
const noteKey = (k: string): (typeof KINDS)[number] | "other" => ((KINDS as readonly string[]).includes(k) ? (k as (typeof KINDS)[number]) : "other");

export const noteText = (t: PT, n: Notification, nameOf: (email: string) => string) => t(`note_${noteKey(n.kind)}`, { who: nameOf(n.by), title: n.title });

/** Opens what a notification is about, a task beside the page, and marks it read. */
export function NoteLink({ note: n, className, children }: { note: Notification; className: string; children: ReactNode }) {
  const read = useMarkRead();
  const base = useCurrentApp()?.basePath ?? "/planner";
  const seen = () => !n.read && read.mutate([n.id]);
  if (n.task_id) return <TaskLink id={n.task_id} onClick={seen} className={className}>{children}</TaskLink>;
  const plan = n.plan_id ? `${base}/plans/${encodeURIComponent(n.plan_id)}` : base;
  return <Link to={n.plan_id && n.doc_id ? `${plan}?tab=docs&doc=${encodeURIComponent(n.doc_id)}` : plan} onClick={seen} className={className}>{children}</Link>;
}
