import { useState } from "react";
import { useNotify } from "@openkaldera/app-sdk";
import { Field, Textarea } from "@openkaldera/ui";
import { useReviewFlow } from "../api/client";
import type { FlowEvent } from "../api/schemas";
import { FormDialog } from "../shared/FormDialog";
import { useLT } from "../shared/frame";

/** Confirm a detection as a lahar, or reject it with the reason (traffic, an excavator, a sensor fault). */
export function ReviewDialog({ event, decision, river, onClose }: { event: FlowEvent; decision: "confirm" | "reject" | null; river: string; onClose: () => void }) {
  const t = useLT();
  const notify = useNotify();
  const review = useReviewFlow();
  const [note, setNote] = useState("");
  const [tried, setTried] = useState(false);
  const close = () => {
    setNote("");
    setTried(false);
    review.reset();
    onClose();
  };
  const reject = decision === "reject";
  return (
    <FormDialog
      open={decision !== null}
      title={reject ? t("rejectTitle", { river }) : t("confirmTitle", { river })}
      description={reject ? t("rejectDescription") : t("confirmDescription")}
      submitLabel={reject ? t("reject") : t("confirm")}
      tone={reject ? "destructive" : "primary"}
      pending={review.isPending}
      error={review.error}
      onClose={close}
      onSubmit={() => {
        setTried(true);
        if (reject && !note.trim()) return;
        review.mutate(
          { id: event.id, decision: decision!, note: note.trim() },
          { onSuccess: () => { notify({ type: "success", header: reject ? t("rejected") : t("confirmed") }); close(); } },
        );
      }}
    >
      <Field label={reject ? t("rejectReason") : t("confirmNote")} hint={reject ? t("rejectReasonHint") : t("confirmNoteHint")} error={tried && reject && !note.trim() ? t("rejectReasonRequired") : null}>
        <Textarea rows={3} value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} />
      </Field>
    </FormDialog>
  );
}
