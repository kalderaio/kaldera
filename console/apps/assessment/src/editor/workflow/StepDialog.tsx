/**
 * Confirming a workflow step: returning and withdrawing need a comment (the author must know why); publishing
 * states what it will do (freeze the report, change the level) before it is done.
 */
import { useEffect, useState } from "react";
import { useT } from "@openkaldera/app-sdk";
import { ConfirmDialog, FormField, Textarea } from "@openkaldera/ui";
import type { Step } from "../../api/assessments";
import { assessmentMessages } from "../../messages";

export function StepDialog({ step, open, onClose, onConfirm, summary, busy }: { step: Step | null; open: boolean; onClose: () => void; onConfirm: (comment: string) => void; summary?: string; busy: boolean }) {
  const t = useT(assessmentMessages);
  const [comment, setComment] = useState("");
  useEffect(() => {
    if (open) setComment("");
  }, [open]);
  if (!step) return null;
  const needsComment = step === "return" || step === "withdraw";
  const title = step === "return" ? t("dlgReturnTitle") : step === "withdraw" ? t("dlgWithdrawTitle") : step === "publish" ? t("dlgPublishTitle") : t("dlgSubmitTitle");
  const body = step === "return" ? t("dlgReturnBody") : step === "withdraw" ? t("dlgWithdrawBody") : step === "publish" ? t("dlgPublishBody") : t("dlgSubmitBody");
  const confirm = step === "return" ? t("actReturn") : step === "withdraw" ? t("actWithdraw") : step === "publish" ? t("actPublish") : t("actSubmit");
  return (
    <ConfirmDialog
      open={open}
      title={title}
      description={body}
      tone={step === "withdraw" ? "destructive" : "primary"}
      confirmLabel={confirm}
      cancelLabel={t("cancel")}
      busy={busy}
      confirmDisabledReason={needsComment && !comment.trim() ? t("dlgCommentMissing") : undefined}
      onCancel={onClose}
      onConfirm={() => onConfirm(comment.trim())}
    >
      {summary && <p className="rounded-lg bg-surface-2 px-3 py-2 font-medium text-fg">{summary}</p>}
      <FormField label={needsComment ? t("dlgCommentRequired") : t("dlgCommentOptional")} stretch>
        <Textarea rows={3} value={comment} aria-required={needsComment || undefined} onChange={(e) => setComment(e.target.value)} />
      </FormField>
    </ConfirmDialog>
  );
}
