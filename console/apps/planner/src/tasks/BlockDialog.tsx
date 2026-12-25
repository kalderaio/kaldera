import { useState } from "react";
import { Button, Dialog, FormField, Textarea } from "@openkaldera/ui";
import { usePT } from "../shared/text";

export function BlockDialog({ onClose, onSubmit }: { onClose: () => void; onSubmit: (reason: string) => void }) {
  const t = usePT();
  const [reason, setReason] = useState("");
  return (
    <Dialog
      open
      size="sm"
      title={t("blockTitle")}
      description={t("blockBody")}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>{t("cancel")}</Button>
          <Button variant="primary" onClick={() => onSubmit(reason.trim())}>{t("markBlocked")}</Button>
        </>
      }
    >
      <FormField label={t("blockReason")} stretch>
        <Textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={3} maxLength={1000} />
      </FormField>
    </Dialog>
  );
}
