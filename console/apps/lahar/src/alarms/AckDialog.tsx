import { useState } from "react";
import { useNotify } from "@openkaldera/app-sdk";
import { Field, Textarea } from "@openkaldera/ui";
import { useAcknowledge } from "../api/client";
import type { Alarm, River } from "../api/schemas";
import { FormDialog } from "../shared/FormDialog";
import { useLT } from "../shared/frame";
import { alarmLabel } from "../shared/ui";

/** Acknowledging says someone is on it, with what they are doing; the alarm stays until the state changes. */
export function AckDialog({ open, onClose, river, alarm }: { open: boolean; onClose: () => void; river: River; alarm: Alarm }) {
  const t = useLT();
  const notify = useNotify();
  const ack = useAcknowledge();
  const [note, setNote] = useState("");
  const [tried, setTried] = useState(false);
  const close = () => {
    setNote("");
    setTried(false);
    ack.reset();
    onClose();
  };
  return (
    <FormDialog
      open={open}
      title={t("ackTitle", { river: river.display_name })}
      description={t("ackDescription", { state: alarmLabel(t, alarm.state) })}
      submitLabel={t("ackSubmit")}
      pending={ack.isPending}
      error={ack.error}
      onClose={close}
      onSubmit={() => {
        setTried(true);
        if (!note.trim()) return;
        ack.mutate({ river: river.id, note: note.trim() }, { onSuccess: () => { notify({ type: "success", header: t("ackDone", { river: river.display_name }) }); close(); } });
      }}
    >
      <Field label={t("ackNote")} hint={t("ackNoteHint")} error={tried && !note.trim() ? t("ackNoteRequired") : null}>
        <Textarea rows={3} value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} />
      </Field>
    </FormDialog>
  );
}
