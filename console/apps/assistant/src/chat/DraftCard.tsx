import { useId, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, ExternalLink, FileText } from "lucide-react";
import { Link } from "react-router";
import { z } from "zod";
import { formatDateTime, useT } from "@openkaldera/app-sdk";
import { apiFetch, ApiError } from "@openkaldera/sdk";
import { Alert, Button, ConfirmDialog } from "@openkaldera/ui";
import type { DraftBlock, DraftKind } from "../contract_gen";
import { BASE } from "../api";
import { assistantMessages } from "../messages";
import { consoleRoute } from "./Answer";
import { useAppFor } from "./blocks/BlockView";

type T = ReturnType<typeof useT<keyof typeof assistantMessages.en>>;

const draftSchema = z.object({
  id: z.string(),
  kind: z.enum(["vona", "broadcast", "assessment", "obslog_report", "obslog_entry"]),
  op: z.string().nullish(),
  title: z.string().nullish().transform((v) => v ?? ""),
  fields: z.record(z.string(), z.unknown()),
  conversation: z.string().nullish(),
  open: z.string().nullish(),
  saved_as: z.string().nullish(),
  saved_href: z.string().nullish(),
  saved_at: z.string().nullish(),
});
type Draft = z.infer<typeof draftSchema>;

const draftKey = (id: string) => ["assistant", "draft", id] as const;

/** Kinds a person may save from the assistant; a log entry only opens in its app. */
const SAVABLE: ReadonlySet<DraftKind> = new Set(["vona", "broadcast", "assessment", "obslog_report"]);

/** The fields a reader looks for first, then the rest in the draft's order. */
const FIRST = ["title", "volcano", "kind", "period_start", "period_end", "slot", "level", "priority", "current_code", "activity", "observed_at"];

function label(t: T, key: string) {
  const k = `field_${key}` as keyof typeof assistantMessages.en;
  return k in assistantMessages.en ? t(k) : key.replace(/_/g, " ");
}

const isEmpty = (v: unknown) => v === null || v === undefined || v === "" || (Array.isArray(v) && v.length === 0);

function Value({ t, value }: { t: T; value: unknown }): ReactNode {
  if (typeof value === "boolean") return t(value ? "draftYes" : "draftNo");
  if (typeof value === "string" || typeof value === "number") return <span className="whitespace-pre-wrap break-words">{String(value)}</span>;
  if (Array.isArray(value)) {
    if (value.every((v) => typeof v !== "object" || v === null)) return value.map(String).join(", ");
    return (
      <ul className="flex flex-col gap-1.5">
        {value.map((v, i) => (
          <li key={i} className="border-s-2 border-line ps-2">
            <Value t={t} value={v} />
          </li>
        ))}
      </ul>
    );
  }
  if (value && typeof value === "object") return <Fields t={t} fields={value as Record<string, unknown>} />;
  return "—";
}

function Fields({ t, fields }: { t: T; fields: Record<string, unknown> }) {
  const keys = Object.keys(fields).filter((k) => !isEmpty(fields[k]));
  keys.sort((a, b) => (FIRST.indexOf(a) + 1 || 99) - (FIRST.indexOf(b) + 1 || 99));
  return (
    <dl className="grid grid-cols-[minmax(6rem,auto)_1fr] gap-x-3 gap-y-1 text-xs">
      {keys.map((k) => (
        <div key={k} className="contents">
          <dt className="text-fg-muted">{label(t, k)}</dt>
          <dd className="min-w-0 text-fg">
            <Value t={t} value={fields[k]} />
          </dd>
        </div>
      ))}
    </dl>
  );
}

function saveError(t: T, e: unknown, app: string) {
  if (!(e instanceof ApiError)) return t("draftErrFailed");
  const message = e.message;
  switch (e.code) {
    case "draft_refused":
      return t("draftErrRefused", { app, message });
    case "text_refused":
      return t("draftErrText", { message: message.replace(/^.*?: /, "") });
    case "owning_forbidden":
      return t("draftErrForbidden", { app });
    case "draft_conflict":
      return t("draftErrConflict", { app, message });
    case "already_saved":
      return t("draftErrSaved");
    case "draft_unavailable":
      return t("draftErrUnavailable", { app });
  }
  return e.status === 403 ? t("draftErrForbidden", { app }) : t("draftErrFailed");
}

/**
 * A draft the assistant proposed, shown in full. The person opens it in its app (the form is filled, nothing saved),
 * or saves it there as a draft after confirming; sending or publishing stays theirs, in the app.
 */
export function DraftCard({ block, conversation }: { block: DraftBlock; conversation: string | null }) {
  const t = useT(assistantMessages);
  const qc = useQueryClient();
  const headingId = useId();
  const [confirming, setConfirming] = useState(false);
  const q = useQuery({
    queryKey: draftKey(block.draft),
    queryFn: () => apiFetch(`${BASE}/drafts/${encodeURIComponent(block.draft)}`, draftSchema),
    retry: false,
  });
  const d: Draft | undefined = q.data;
  const open = consoleRoute(d?.open ?? block.open ?? "");
  const appName = useAppFor(open);
  const app = appName ?? t("draftItsApp");
  const conv = d?.conversation ?? conversation;
  const save = useMutation({
    mutationFn: () => apiFetch(`${BASE}/conversations/${encodeURIComponent(conv!)}/drafts/${encodeURIComponent(block.draft)}/save`, draftSchema, { method: "POST" }),
    onSuccess: (saved) => {
      qc.setQueryData(draftKey(block.draft), saved);
      setConfirming(false);
    },
    onError: (e) => {
      setConfirming(false);
      if (e instanceof ApiError && (e.code === "text_refused" || e.code === "already_saved")) void qc.invalidateQueries({ queryKey: draftKey(block.draft) });
    },
  });
  const kind = t(`draft_${block.draft_kind}`);
  const savedHref = consoleRoute(d?.saved_href ?? "");
  const savable = SAVABLE.has(block.draft_kind) && !!conv;

  return (
    <section aria-labelledby={headingId} className="rounded-lg border border-line bg-surface-2/60 px-3 py-2">
      <div className="flex items-start gap-2">
        <FileText aria-hidden className="mt-0.5 size-4 shrink-0 text-fg-muted" />
        <div className="min-w-0 flex-1">
          <h3 id={headingId} className="flex flex-wrap items-baseline gap-x-2">
            <span className="text-sm font-semibold text-fg">{block.title || d?.title || kind}</span>
            <span className="text-xs font-normal text-fg-muted">{kind}</span>
          </h3>
          <p className="mt-0.5 text-xs text-fg-subtle">{SAVABLE.has(block.draft_kind) ? t("draftReview") : t("draftEntryOnly")}</p>
        </div>
      </div>

      <div className="mt-2">
        {q.isPending ? (
          <p className="text-xs text-fg-muted" role="status">
            {t("draftLoading")}
          </p>
        ) : q.isError || !d ? (
          <p className="text-xs text-bad" role="alert">
            {t("draftLoadFailed")}
          </p>
        ) : Object.keys(d.fields).length === 0 ? (
          <p className="text-xs text-fg-muted">{t("draftEmpty")}</p>
        ) : (
          <Fields t={t} fields={d.fields} />
        )}
      </div>

      {d?.saved_as && (
        <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-fg" role="status">
          <CheckCircle2 aria-hidden className="size-3.5 text-ok" />
          <span>
            {t("draftSaved", { app })}
            {d.saved_at && <span className="text-fg-muted"> · {formatDateTime(d.saved_at)}</span>}
          </span>
          {savedHref && (
            <Link to={savedHref} className="font-medium text-link hover:underline focus-visible:outline-2 focus-visible:outline-accent">
              {t("draftOpenSaved")}
            </Link>
          )}
        </div>
      )}
      {save.isError && (
        <div className="mt-2">
          <Alert type="error" announce>
            {saveError(t, save.error, app)}
          </Alert>
        </div>
      )}

      <div className="mt-2 flex flex-wrap items-center justify-end gap-2">
        {open && (
          <Link
            to={open}
            className="flex items-center gap-1 rounded px-1 text-xs font-medium text-link hover:underline focus-visible:outline-2 focus-visible:outline-accent"
          >
            {appName ? t("openInNamed", { app: appName }) : t("openInApp")}
            <ExternalLink aria-hidden className="size-3" />
          </Link>
        )}
        {savable && d && !d.saved_as && (
          <Button size="xs" variant="secondary" onClick={() => setConfirming(true)} disabled={save.isPending}>
            {t("draftSave")}
          </Button>
        )}
      </div>

      <ConfirmDialog
        open={confirming}
        tone="primary"
        title={t("draftSaveTitle", { app })}
        description={t("draftSaveBody", { app })}
        confirmLabel={t("draftSave")}
        cancelLabel={t("cancel")}
        busy={save.isPending}
        onCancel={() => setConfirming(false)}
        onConfirm={() => save.mutate()}
      />
    </section>
  );
}
