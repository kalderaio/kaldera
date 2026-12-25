import { Lock } from "lucide-react";
import { useT } from "@openkaldera/app-sdk";
import { settingsMessages } from "../messages";

/** Shown on every page to a user who may look but not change. */
export function ReadOnlyNote() {
  const t = useT(settingsMessages);
  return (
    <p role="note" className="mb-4 flex items-start gap-2 rounded-lg border border-line bg-surface-2 px-3 py-2 text-sm text-fg-muted">
      <Lock aria-hidden className="mt-0.5 size-4 shrink-0" />
      <span>
        <strong className="font-semibold text-fg">{t("readOnlyTitle")}.</strong> {t("readOnlyBody")}
      </span>
    </p>
  );
}
