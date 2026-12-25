import { useState } from "react";
import { useNotify } from "@openkaldera/app-sdk";
import { Checkbox, ConfirmDialog, FormField, Textarea } from "@openkaldera/ui";
import { usePlanAction } from "../api/client";
import type { Plan } from "../api/schemas";
import type { PlanAction } from "../model/domain";
import { usePT } from "../shared/text";

/** Confirms a workflow step, with the comment the history keeps; a return or a cancellation needs a reason. */
export function PlanActionDialog({ plan, action, onClose }: { plan: Plan; action: PlanAction; onClose: () => void }) {
  const t = usePT();
  const run = usePlanAction();
  const notify = useNotify();
  const [comment, setComment] = useState("");
  const [force, setForce] = useState(false);
  const needsReason = action === "reject" || action === "cancel";
  const openTasks = plan.progress.tasks - plan.progress.done;
  return (
    <ConfirmDialog
      open
      tone={action === "cancel" || action === "reject" ? "destructive" : "primary"}
      title={t(`planActionTitle_${action}`, { title: plan.title })}
      description={t(`planActionBody_${action}`)}
      confirmLabel={t(`planAction_${action}`)}
      busy={run.isPending}
      error={run.error}
      confirmDisabledReason={needsReason && !comment.trim() ? t("reasonRequired") : action === "complete" && openTasks > 0 && !force ? t("completeOpenTasks", { count: openTasks }) : undefined}
      onCancel={onClose}
      onConfirm={() =>
        run.mutate(
          { id: plan.id, action, comment: comment.trim() || undefined, force: action === "complete" && force ? true : undefined },
          {
            onSuccess: () => {
              notify({ type: "success", header: t(`planActionDone_${action}`, { title: plan.title }) });
              onClose();
            },
          },
        )
      }
    >
      <FormField label={needsReason ? t("reason") : t("commentOptional")} stretch>
        <Textarea value={comment} onChange={(e) => setComment(e.target.value)} rows={3} maxLength={4000} />
      </FormField>
      {action === "complete" && openTasks > 0 && (
        <Checkbox checked={force} onChange={setForce}>
          {t("completeAnyway", { count: openTasks })}
        </Checkbox>
      )}
    </ConfirmDialog>
  );
}
