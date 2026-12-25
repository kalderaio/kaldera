/** One shift at one post: its observations in time order, each drawn, and signing it, after which nothing in it changes. */
import { useState } from "react";
import { Link, useParams } from "react-router";
import { ArrowLeft, Lock, PenLine, Plus } from "lucide-react";
import { useNotify } from "@openkaldera/app-sdk";
import { useRecordVolcano } from "@openkaldera/registry";
import { Alert, Badge, Button, buttonClass, Card, ConfirmDialog, EmptyState, ErrorState, FormField, Loading, PageHeader, Textarea, useNow } from "@openkaldera/ui";
import { usePosts, useShift, useSignShift, useVolcanoes } from "../api/hooks";
import { op } from "../shared/paths";
import { usePerms } from "../shared/perms";
import { fmt, useOT } from "../text";
import { EntryRow } from "./EntryRow";

export function ShiftPage() {
  const t = useOT();
  const notify = useNotify();
  const perms = usePerms();
  const now = useNow(60_000);
  const { id = "" } = useParams();
  const q = useShift(id);
  useRecordVolcano(q.data?.volcano);
  const posts = usePosts(q.data?.volcano || undefined);
  const volcanoes = useVolcanoes();
  const sign = useSignShift();
  const [open, setOpen] = useState(false);
  const [comment, setComment] = useState("");

  if (q.isPending) return <Loading label={t("loading")} />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  const s = q.data;
  const post = (posts.data ?? []).find((p) => p.id === s.post_id);
  const tz = volcanoes.data?.find((v) => v.id === s.volcano)?.timezone ?? "UTC";
  const canWrite = perms.can("obslog.log.write");
  const signed = s.status === "signed";
  const started = Date.parse(s.start) <= now;
  const entries = [...s.entries].sort((a, b) => Date.parse(a.observed_at) - Date.parse(b.observed_at));
  const name = post?.display_name ?? s.post_id;

  return (
    <>
      <PageHeader
        title={t("shiftTitle", { post: name, date: fmt.date(s.start, tz) })}
        description={t("shiftRange", { from: fmt.dateTime(s.start, tz), to: fmt.time(s.end, tz) })}
        breadcrumbs={
          <Link to={op(`log?volcano=${encodeURIComponent(s.volcano)}`)} className="inline-flex items-center gap-1 text-link hover:underline">
            <ArrowLeft aria-hidden className="size-3.5" />
            {t("backToShifts")}
          </Link>
        }
        actions={
          canWrite &&
          !signed && (
            <>
              <Link to={op(`log/new?post=${encodeURIComponent(s.post_id)}`)} className={buttonClass("secondary")}>
                <Plus aria-hidden className="size-4" />
                {t("addObservation")}
              </Link>
              <Button variant="primary" onClick={() => setOpen(true)} disabled={!started || entries.length === 0} disabledReason={!started ? t("shiftNotStarted") : entries.length === 0 ? t("shiftEmpty") : undefined}>
                <PenLine aria-hidden className="size-4" />
                {t("signShift")}
              </Button>
            </>
          )
        }
      />
      <div className="mb-4 flex flex-wrap items-center gap-2 text-sm">
        {signed ? (
          <Badge tone="ok">
            <Lock aria-hidden className="size-3" />
            {t("shiftSignedAt", { who: s.signed_by, time: fmt.dateTime(s.signed_at ?? s.end, tz) })}
          </Badge>
        ) : (
          <Badge tone={Date.parse(s.end) < now ? "warn" : "info"}>{t(Date.parse(s.end) < now ? "shiftUnsigned" : "shiftOpen")}</Badge>
        )}
        <span className="text-fg-muted">{t("entryCount", { count: entries.length })}</span>
        {s.observers.length > 0 && <span className="text-fg-muted">{t("observersList", { names: s.observers.join(", ") })}</span>}
      </div>
      {signed && s.sign_comment && (
        <div className="mb-4">
          <Alert type="info" header={t("signCommentTitle")}>
            {s.sign_comment}
          </Alert>
        </div>
      )}
      <Card>
        {entries.length === 0 ? (
          <EmptyState title={t("shiftEmpty")} description={t("shiftEmptyBody")} />
        ) : (
          <ol className="divide-y divide-line">
            {entries.map((e) => (
              <li key={e.id}>
                <EntryRow entry={e} postName={name} azimuth={post?.view_azimuth_deg} tz={tz} canWrite={canWrite} />
              </li>
            ))}
          </ol>
        )}
      </Card>
      <ConfirmDialog
        open={open}
        tone="primary"
        title={t("signShiftTitle")}
        description={t("signShiftBody", { count: entries.length })}
        confirmLabel={t("signShift")}
        cancelLabel={t("cancel")}
        busy={sign.isPending}
        error={sign.error}
        onCancel={() => setOpen(false)}
        onConfirm={() =>
          sign.mutate(
            { id: s.id, comment },
            {
              onSuccess: () => {
                setOpen(false);
                notify({ type: "success", header: t("shiftSignedToast") });
              },
            },
          )
        }
      >
        <FormField label={t("signComment")} description={t("optional")}>
          <Textarea rows={3} maxLength={1000} value={comment} onChange={(e) => setComment(e.target.value)} />
        </FormField>
      </ConfirmDialog>
    </>
  );
}
