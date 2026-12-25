import { useState } from "react";
import { useT } from "@openkaldera/i18n";
import { registryMessages } from "../messages";
import { ConfirmDialog, Field, Textarea } from "@openkaldera/ui";
import { useRegistryWrite } from "../api";

/** Asks for a reason, then runs a delete. The registry refuses a delete without one; the change log keeps it. */
export function DeleteDialog({
  open,
  title,
  body,
  onClose,
  run,
  onDeleted,
  confirmLabel,
  tone = "destructive",
}: {
  open: boolean;
  title: string;
  body: string;
  onClose: () => void;
  run: (reason: string) => Promise<unknown>;
  onDeleted?: () => void;
  /** The button's words; "Delete" by default. Retiring uses the same reason form. */
  confirmLabel?: string;
  /** primary for a step that can be undone, such as retiring a place that can be restored. */
  tone?: "destructive" | "primary";
}) {
  const t = useT(registryMessages);
  const [reason, setReason] = useState("");
  const write = useRegistryWrite(() => run(reason.trim()));
  const confirm = () => {
    write.mutate(undefined, {
      onSuccess: () => {
        setReason("");
        onClose();
        onDeleted?.();
      },
    });
  };
  return (
    <ConfirmDialog
      open={open}
      title={title}
      description={body}
      tone={tone}
      confirmLabel={confirmLabel ?? t("deleteConfirm")}
      cancelLabel={t("cancel")}
      busy={write.isPending}
      error={write.error}
      confirmDisabledReason={reason.trim() ? undefined : t("deleteReasonRequired")}
      onConfirm={confirm}
      onCancel={onClose}
    >
      <Field label={t("deleteReason")} hint={t("deleteReasonHint")}>
        <Textarea value={reason} onChange={(e) => setReason(e.target.value)} aria-required />
      </Field>
    </ConfirmDialog>
  );
}
