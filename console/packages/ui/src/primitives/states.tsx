import { clsx } from "clsx";
import { AlertTriangle, Inbox, Loader2 } from "lucide-react";
import { format } from "@openkaldera/i18n";
import { errorHelp, errorMessage, errorReference } from "../errorHelp";
import { uiMessages } from "../messages";
import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "./Button";
import type { Tone } from "./badges";

export function Loading({ label }: { label?: string }) {
  return (
    <div role="status" data-loading="true" className="flex min-h-32 items-center justify-center gap-2 py-12 text-sm text-fg-muted">
      <Loader2 aria-hidden className="size-4 animate-spin motion-reduce:animate-none" />
      {label ?? format(uiMessages, "loading")}
    </div>
  );
}

export function EmptyState({
  title,
  description,
  action,
  icon: Icon = Inbox,
  tone = "neutral",
  headingLevel = 3,
}: {
  title: string;
  description: string;
  action?: ReactNode;
  icon?: LucideIcon;
  tone?: Tone;
  /** The heading level for the title: 1 when the empty state is the whole page (one h1 per page). */
  headingLevel?: 1 | 2 | 3;
}) {
  const H = `h${headingLevel}` as "h1" | "h2" | "h3";
  return (
    <div className="flex flex-col items-center justify-center gap-2 px-6 py-12 text-center">
      <Icon aria-hidden className={clsx("size-8", tone === "ok" ? "text-ok" : "text-fg-subtle")} />
      <H className="text-sm font-medium text-fg">{title}</H>
      <p className="max-w-sm text-sm text-fg-muted">{description}</p>
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}

export function ErrorState({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const message = error instanceof Error ? error.message : format(uiMessages, "somethingWrong");
  const status = typeof error === "object" && error !== null && "status" in error ? (error as { status: number }).status : 0;
  const help = errorHelp(error);
  const hint = help
    ? `${help.cause} ${help.fix}`
    : status === 401 || status === 403
      ? format(uiMessages, "authHint")
      : status === 0
        ? format(uiMessages, "serviceHint")
        : null;
  return (
    <div role="alert" className="flex flex-wrap items-start gap-3 rounded-lg border border-bad/40 bg-bad-soft p-4 text-sm">
      <AlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0 text-bad" />
      <div className="min-w-48 flex-1">
        <div className="break-words font-medium text-bad">{message}</div>
        {hint && <div className="mt-1 text-fg-muted">{hint}</div>}
        {help && <div className="mt-1 break-all text-xs text-fg-muted">{errorReference(help)}</div>}
      </div>
      {onRetry && (
        <Button size="sm" onClick={onRetry}>
          {format(uiMessages, "retry")}
        </Button>
      )}
    </div>
  );
}

/** An error beside the form or button that caused it: what is wrong, what to do, and what to quote when asking for help. */
export function ErrorNote({ error, className }: { error: unknown; className?: string }) {
  if (!error) return null;
  const help = errorHelp(error);
  return (
    <div role="alert" className={clsx("rounded-md bg-bad-soft px-3 py-2 text-sm", className)}>
      <p className="break-words text-bad">{errorMessage(error)}</p>
      {help && <p className="mt-1 text-fg">{help.fix}</p>}
      {help && <p className="mt-1 break-all text-xs text-fg-muted">{errorReference(help)}</p>}
    </div>
  );
}
