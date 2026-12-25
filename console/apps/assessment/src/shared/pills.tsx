/** An assessment's status and kind as small labels. */
import clsx from "clsx";
import { useT } from "@openkaldera/app-sdk";
import type { Kind, Status } from "../api/schemas";
import { assessmentMessages } from "../messages";

const TONE: Record<Status, string> = {
  draft: "bg-surface-2 text-fg-muted",
  in_review: "bg-warn-soft text-warn",
  published: "bg-ok-soft text-ok",
  withdrawn: "bg-bad-soft text-bad",
};

export const STATUS_KEY = { draft: "statusDraft", in_review: "statusInReview", published: "statusPublished", withdrawn: "statusWithdrawn" } as const;
export const KIND_KEY = { daily: "kindDaily", weekly: "kindWeekly", special: "kindSpecial" } as const;

export function StatusPill({ status }: { status: Status }) {
  const t = useT(assessmentMessages);
  return <span className={clsx("inline-flex h-5 items-center whitespace-nowrap rounded-full px-2 text-xs font-semibold", TONE[status])}>{t(STATUS_KEY[status])}</span>;
}

export function KindLabel({ kind }: { kind: Kind }) {
  const t = useT(assessmentMessages);
  return <span className="text-xs font-semibold uppercase tracking-wide text-fg-muted">{t(KIND_KEY[kind])}</span>;
}
