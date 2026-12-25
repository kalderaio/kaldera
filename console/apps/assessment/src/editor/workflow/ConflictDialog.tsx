/** Someone saved the report first (HTTP 412): load their version, or apply mine over it. */
import { useT } from "@openkaldera/app-sdk";
import { formatInstant } from "@openkaldera/wavecharts";
import { ConfirmDialog } from "@openkaldera/ui";
import type { Assessment } from "../../api/schemas";
import { assessmentMessages } from "../../messages";

export function ConflictDialog({ current, tz, onLoad, onOverwrite, onClose }: { current: Assessment | null; tz: string; onLoad: () => void; onOverwrite: () => void; onClose: () => void }) {
  const t = useT(assessmentMessages);
  const draft = current?.status === "draft";
  return (
    <ConfirmDialog
      open={!!current}
      title={t("conflictTitle")}
      tone={draft ? "destructive" : "primary"}
      confirmLabel={draft ? t("conflictOverwrite") : t("conflictLoad")}
      cancelLabel={t("cancel")}
      secondaryAction={draft ? { label: t("conflictLoad"), onClick: onLoad } : undefined}
      onConfirm={draft ? onOverwrite : onLoad}
      onCancel={onClose}
    >
      {current && (
        <p className="text-fg-muted">
          {t("conflictBody", { version: current.version, time: formatInstant(Date.parse(current.updated_at), tz, false).slice(11, 16) })}
          {!draft && ` ${t("conflictNotDraft")}`}
        </p>
      )}
    </ConfirmDialog>
  );
}
