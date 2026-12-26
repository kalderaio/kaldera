/** The picker's dialogs: confirming a delete, and resolving a save conflict (shortcuts are in the help centre). */
import { formatInZone, useT } from "@openkaldera/app-sdk";
import { ConfirmDialog } from "@openkaldera/ui";
import { pickerMessages } from "../messages";
import type { Conflict } from "./useDraft";

export function PickerDialogs({
  confirmDelete,
  closeDelete,
  onDelete,
  conflict,
  closeConflict,
  onLoadTheirs,
  onOverwrite,
}: {
  confirmDelete: boolean;
  closeDelete: () => void;
  onDelete: () => void;
  conflict: Conflict | null;
  closeConflict: () => void;
  onLoadTheirs: (c: Conflict) => void;
  onOverwrite: (c: Conflict) => void;
}) {
  const t = useT(pickerMessages);
  return (
    <>
      <ConfirmDialog
        open={confirmDelete}
        title={t("deleteTitle")}
        description={t("deleteBody")}
        confirmLabel={t("deleteEvent")}
        cancelLabel={t("cancel")}
        onConfirm={onDelete}
        onCancel={closeDelete}
      />

      <ConfirmDialog
        open={!!conflict}
        title={t("conflictTitle")}
        confirmLabel={t("conflictOverwrite")}
        cancelLabel={t("cancel")}
        secondaryAction={{ label: t("conflictLoad"), onClick: () => conflict && onLoadTheirs(conflict) }}
        onConfirm={() => conflict && onOverwrite(conflict)}
        onCancel={closeConflict}
      >
        {conflict && (
          <p className="text-fg-muted">
            {t("conflictBody", { author: conflict.current.author, version: conflict.current.version, time: formatInZone(conflict.current.updated_at, { timeStyle: "medium" }) })}
          </p>
        )}
      </ConfirmDialog>
    </>
  );
}
