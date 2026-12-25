import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { ArrowRight, Download, FilePen, Printer, RotateCcw, ShieldCheck, Undo2 } from "lucide-react";
import { useNotify, useShell } from "@openkaldera/app-sdk";
import { buttonClass, Button, Container, CopyButton, Dialog, EmptyState, ErrorState, Flashbar, FormField, Loading, PageHeader, ProportionBar, Textarea } from "@openkaldera/ui";
import { useDeliveries, useNotice, useNoticeAction, useObservations, useRetryDeliveries } from "../api/hooks";
import type { Delivery, Notice } from "../api/schemas";
import { CodeChip } from "../shared/codes";
import { ap } from "../shared/paths";
import { usePerms } from "../shared/perms";
import { fmt, useAT } from "../text";
import { DeliveryBadge, StatusBadge, useReasonText } from "./StatusBadge";

export function NoticePage() {
  const t = useAT();
  const { id = "" } = useParams();
  const q = useNotice(id);
  if (q.isPending) return <Loading label={t("loading")} />;
  if (q.isError)
    return (
      <>
        <PageHeader title={t("noticeTitleFallback")} />
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      </>
    );
  return <NoticeView n={q.data} />;
}

export function downloadText(n: Notice) {
  const blob = new Blob([n.text ?? ""], { type: "text/plain" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `${(n.subject ?? "vona").replace(/[^A-Z0-9]+/gi, "-")}.txt`;
  a.click();
  URL.revokeObjectURL(a.href);
}

function NoticeView({ n }: { n: Notice }) {
  const t = useAT();
  const nav = useNavigate();
  const notify = useNotify();
  const { user } = useShell();
  const perms = usePerms();
  const action = useNoticeAction();
  const [returning, setReturning] = useState(false);
  const [approving, setApproving] = useState(false);
  const [comment, setComment] = useState("");
  const own = !!user && n.submitted_by === user.subject;
  const canReview = perms.can("aviation.notices.approve");

  const run = async (a: "approve" | "return" | "correct") => {
    try {
      const out = await action.mutateAsync({ id: n.id, action: a, comment });
      setReturning(false);
      setApproving(false);
      setComment("");
      if (a === "correct") nav(ap(`compose/${out.id}`));
      else if (a === "return") nav(ap(`compose/${out.id}`));
      notify({ type: "success", header: a === "approve" ? t("sent", { number: out.number ?? "" }) : a === "return" ? t("returnedDone") : t("correctionStarted") });
    } catch (e) {
      notify({ type: "error", header: t("actionFailed"), content: e instanceof Error ? e.message : undefined });
    }
  };

  const title = n.number ? t("noticeTitle", { number: n.number, volcano: n.volcano_name || n.volcano }) : t("noticeTitleDraft", { volcano: n.volcano_name || n.volcano });
  return (
    <>
      <PageHeader
        title={title}
        breadcrumbs={
          <Link to={ap("notices")} className="text-link hover:underline">
            {t("navNotices")}
          </Link>
        }
        actions={
          <>
            {n.status === "pending_approval" && canReview && (
              <>
                <Button variant="primary" onClick={() => setApproving(true)} disabled={own || action.isPending} disabledReason={own ? t("ownNotice") : undefined}>
                  <ShieldCheck aria-hidden className="size-4" />
                  {t("approveSend")}
                </Button>
                <Button onClick={() => setReturning(true)} disabled={own || action.isPending} disabledReason={own ? t("ownNotice") : undefined}>
                  <Undo2 aria-hidden className="size-4" />
                  {t("returnToDrafter")}
                </Button>
              </>
            )}
            {n.status === "draft" && perms.can("aviation.notices.create") && (
              <Link to={ap(`compose/${n.id}`)} className={buttonClass("primary")}>
                <FilePen aria-hidden className="size-4" />
                {t("editDraft")}
              </Link>
            )}
            {n.status === "sent" && !n.corrected_by && perms.can("aviation.notices.create") && (
              <Button onClick={() => run("correct")} loading={action.isPending}>
                <RotateCcw aria-hidden className="size-4" />
                {t("correct")}
              </Button>
            )}
            {n.text && (
              <Link to={ap(`notices/${n.id}/print`)} className={buttonClass("secondary")}>
                <Printer aria-hidden className="size-4" />
                {t("printView")}
              </Link>
            )}
          </>
        }
      />
      <div className="mb-4 flex flex-col gap-3">
        {n.status_indicator && <Flashbar tone="warn" title={t("indicatorBanner", { indicator: n.status_indicator })} />}
        {n.corrected_by && (
          <Flashbar tone="warn" title={t("correctedBanner")}>
            <Link to={ap(`notices/${n.corrected_by}`)} className="font-medium text-link hover:underline">
              {t("openCorrection")}
            </Link>
          </Flashbar>
        )}
        {n.corrects && (
          <Flashbar tone="info" title={t("correctsBanner")}>
            <Link to={ap(`notices/${n.corrects}`)} className="font-medium text-link hover:underline">
              {t("openCorrected")}
            </Link>
          </Flashbar>
        )}
        {n.status === "pending_approval" && <Flashbar tone="info" title={t("pendingBanner", { by: n.submitted_by })}>{own ? t("pendingOwn") : canReview ? t("pendingReview") : t("pendingWait")}</Flashbar>}
      </div>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="flex min-w-0 flex-col gap-4">
          <Container
            title={n.status === "sent" ? t("textAsSent") : t("textAwaiting")}
            description={n.subject ?? undefined}
            actions={
              n.text && (
                <>
                  <CopyButton text={n.text} label={t("copyText")} />
                  <Button size="sm" onClick={() => downloadText(n)}>
                    <Download aria-hidden className="size-4" />
                    {t("downloadTxt")}
                  </Button>
                </>
              )
            }
            flush
          >
            {n.text ? <pre tabIndex={0} aria-label={t("textAsSent")} className="overflow-auto whitespace-pre-wrap break-words px-5 py-4 font-mono text-sm leading-6 text-fg">{n.text}</pre> : <p className="px-5 py-4 text-sm text-fg-muted">{t("noTextYet")}</p>}
          </Container>
          {n.status === "sent" && <Deliveries n={n} />}
        </div>
        <div className="flex min-w-0 flex-col gap-4">
          <Facts n={n} />
          <History n={n} />
          <Evidence n={n} />
        </div>
      </div>

      <Dialog
        open={approving}
        title={t("approveTitle")}
        description={t("approveBody")}
        onClose={() => setApproving(false)}
        footer={
          <>
            <Button onClick={() => setApproving(false)}>{t("cancel")}</Button>
            <Button variant="primary" loading={action.isPending} onClick={() => run("approve")}>
              {t("approveSend")}
            </Button>
          </>
        }
      >
        <pre tabIndex={0} aria-label={t("textAwaiting")} className="max-h-72 overflow-auto whitespace-pre-wrap rounded-md bg-surface-2 p-3 font-mono text-xs leading-5 text-fg">{n.text}</pre>
      </Dialog>
      <Dialog
        open={returning}
        title={t("returnTitle")}
        description={t("returnBody")}
        onClose={() => setReturning(false)}
        footer={
          <>
            <Button onClick={() => setReturning(false)}>{t("cancel")}</Button>
            <Button variant="primary" loading={action.isPending} disabled={!comment.trim()} disabledReason={!comment.trim() ? t("commentRequired") : undefined} onClick={() => run("return")}>
              {t("returnToDrafter")}
            </Button>
          </>
        }
      >
        <FormField label={t("returnComment")} stretch>
          <Textarea rows={4} value={comment} onChange={(e) => setComment(e.target.value)} />
        </FormField>
      </Dialog>
    </>
  );
}

function Facts({ n }: { n: Notice }) {
  const t = useAT();
  const row = (label: string, value: React.ReactNode) => (
    <div className="flex flex-wrap justify-between gap-x-4 gap-y-0.5 border-b border-line py-2 text-sm last:border-0">
      <dt className="text-fg-muted">{label}</dt>
      <dd className="min-w-0 text-end text-fg">{value}</dd>
    </div>
  );
  return (
    <Container title={t("factsTitle")}>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        {n.previous_code && <CodeChip code={n.previous_code} size="md" />}
        {n.previous_code && <ArrowRight aria-label={t("changedTo")} className="size-5 text-fg-muted" />}
        <CodeChip code={n.current_code} size="md" />
        <StatusBadge notice={n} />
      </div>
      <dl>
        {row(t("fIssued"), n.issued_at ? `${fmt.utc(n.issued_at)} UTC` : t("notIssued"))}
        {row(t("fActivity"), t(`act_${n.activity}`))}
        {row(t("fCloudKind"), n.cloud_kind === "height" && n.cloud_height_m !== null ? t("obsHeight", { m: fmt.num(n.cloud_height_m), ref: t(`ref_${n.cloud_ref}`) }) : t(`cloud_${n.cloud_kind}`))}
        {row(t("draftedBy"), n.created_by || "—")}
        {row(t("submittedBy"), n.submitted_by || "—")}
        {row(t("approvedBy"), n.approved_by || "—")}
        {row(t("sentBy"), n.sent_by || "—")}
      </dl>
    </Container>
  );
}

function History({ n }: { n: Notice }) {
  const t = useAT();
  return (
    <Container title={t("historyTitle")}>
      <ol className="relative ms-2 border-s border-line">
        {[...n.history].reverse().map((h, i) => (
          <li key={i} className="mb-3 ms-4 last:mb-0">
            <span aria-hidden className="absolute -start-1.5 mt-1.5 size-3 rounded-full border-2 border-surface bg-accent" />
            <p className="text-sm text-fg">{t(`hist_${h.action}`, { by: h.by })}</p>
            <p className="text-xs text-fg-muted">{fmt.dateTime(h.at)}</p>
            {h.comment && <p className="mt-1 rounded-md bg-surface-2 px-2 py-1 text-sm text-fg">{h.comment}</p>}
          </li>
        ))}
      </ol>
    </Container>
  );
}

function Evidence({ n }: { n: Notice }) {
  const t = useAT();
  const obs = useObservations({ volcano: n.volcano });
  if (n.observation_ids.length === 0) return null;
  const list = (obs.data ?? []).filter((o) => n.observation_ids.includes(o.id));
  return (
    <Container title={t("secEvidence")}>
      <ul className="flex flex-col gap-2 text-sm">
        {list.map((o) => (
          <li key={o.id} className="flex flex-wrap justify-between gap-2">
            <span className="text-fg">{o.height_m !== null ? t("obsHeight", { m: fmt.num(o.height_m), ref: t(`ref_${o.height_ref}`) }) : t("obsNoHeight")} · {t(`src_${o.source}`)}</span>
            <span className="text-fg-muted">{fmt.dateTime(o.observed_at)}</span>
          </li>
        ))}
      </ul>
      <Link to={ap("observations")} className="mt-3 inline-block text-sm font-medium text-link hover:underline">
        {t("openObservations")}
      </Link>
    </Container>
  );
}

function Deliveries({ n }: { n: Notice }) {
  const t = useAT();
  const perms = usePerms();
  const notify = useNotify();
  const reason = useReasonText();
  const q = useDeliveries(n.id, true);
  const retry = useRetryDeliveries();
  const rows = q.data ?? [];
  const ok = rows.filter((d) => ["delivered", "read"].includes(d.status) || (d.channel === "aftn" && d.status === "sent")).length;
  const failed = rows.filter((d) => d.status === "failed" || d.status === "excluded").length;
  const waiting = rows.length - ok - failed;
  const retryable = rows.some((d) => d.retryable || d.reason === "no_contact");
  return (
    <Container
      title={t("deliveriesTitle")}
      description={t("deliveriesHint")}
      actions={
        perms.can("aviation.notices.send") &&
        retryable && (
          <Button
            size="sm"
            loading={retry.isPending}
            onClick={() =>
              retry.mutate(n.id, {
                onSuccess: (r) => notify({ type: "success", header: t("retried", { count: r.retried }) }),
                onError: (e) => notify({ type: "error", header: t("actionFailed"), content: e.message }),
              })
            }
          >
            <RotateCcw aria-hidden className="size-4" />
            {t("retryFailed")}
          </Button>
        )
      }
    >
      {q.isPending ? (
        <Loading />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : rows.length === 0 ? (
        <EmptyState title={t("noDeliveries")} description={t("noDeliveriesBody")} />
      ) : (
        <>
          <ProportionBar
            label={t("deliveriesTitle")}
            items={[
              { key: "ok", label: t("dsumDelivered"), count: ok, tone: "ok" },
              { key: "wait", label: t("dsumWaiting"), count: waiting, tone: "info" },
              { key: "bad", label: t("dsumFailed"), count: failed, tone: "bad" },
            ]}
          />
          <ul className="mt-4 divide-y divide-line">
            {rows.map((d) => (
              <DeliveryRow key={d.recipient_id} d={d} reason={reason(d.reason)} />
            ))}
          </ul>
        </>
      )}
    </Container>
  );
}

function DeliveryRow({ d, reason }: { d: Delivery; reason: string }) {
  const t = useAT();
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2.5">
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium text-fg">{d.recipient_name}</span>
        <span className="block break-all text-xs text-fg-muted">
          {t(`kind_${d.kind as "vaac"}`)} · {t(`channel_${d.channel}`)} · {d.address}
        </span>
        {reason && <span className="block text-xs text-fg-muted">{reason}</span>}
      </span>
      <span className="flex flex-col items-end gap-0.5">
        <DeliveryBadge d={d} />
        {d.updated_at && <span className="text-xs text-fg-muted">{fmt.ago(d.updated_at)}</span>}
      </span>
    </li>
  );
}
