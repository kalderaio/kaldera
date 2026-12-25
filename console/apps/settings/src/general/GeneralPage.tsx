/** General settings. Administrators edit; everyone else reads. */
import clsx from "clsx";
import { Check } from "lucide-react";
import { formatDateTime, useT } from "@openkaldera/app-sdk";
import { usePlatformPermissions } from "@openkaldera/sdk";
import { apiErrorText } from "@openkaldera/sdk";
import { Button, Card, ConfirmDialog, ErrorState, Loading, PageHeader } from "@openkaldera/ui";
import { settingsMessages } from "../messages";
import { ReadOnlyNote } from "../shared/ReadOnlyNote";
import { DefaultsSection } from "./sections/DefaultsSection";
import { IdentitySection } from "./sections/IdentitySection";
import { NoticeSection } from "./sections/NoticeSection";
import { SecuritySection } from "./sections/SecuritySection";
import { SupportSection } from "./sections/SupportSection";
import { useSettingsDraft } from "./useSettingsDraft";

export function GeneralPage() {
  const t = useT(settingsMessages);
  const perms = usePlatformPermissions(["iam.settings.update"]);
  const admin = perms.can("iam.settings.update");
  const d = useSettingsDraft();

  if (d.query.isPending) return <Loading label={t("loading")} />;
  if (d.query.isError) return <ErrorState error={d.query.error} onRetry={() => d.query.refetch()} />;
  const draft = d.draft;
  if (!draft || !d.base) return <Loading label={t("loading")} />;
  const ro = !admin;
  const changed = d.base.updated_by
    ? t("lastChanged", { time: formatDateTime(d.base.updated_at ?? ""), who: d.base.updated_by })
    : t("neverChanged");

  return (
    <>
      <PageHeader title={t("generalTitle")} description={t("generalDescription")} />
      {ro && !perms.pending && <ReadOnlyNote />}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void d.submit();
        }}
      >
        <Card className="px-5 pb-1 pt-6">
          <IdentitySection value={draft.observatory} disabled={ro} onChange={(p) => d.set("observatory", p)} />
          <DefaultsSection value={draft.defaults} disabled={ro} onChange={(p) => d.set("defaults", p)} />
          <SupportSection value={draft.support} disabled={ro} onChange={(p) => d.set("support", p)} />
          <NoticeSection value={draft.notice} disabled={ro} title={draft.observatory.name || draft.observatory.short_name || "kaldera"} onChange={(p) => d.set("notice", p)} />
          <SecuritySection value={draft.security} disabled={ro} onChange={(p) => d.set("security", p)} />
        </Card>

        <div
          className={clsx(
            "sticky bottom-0 z-10 -mx-4 mt-4 flex flex-wrap items-center gap-3 border-t border-line bg-canvas/95 px-4 py-3 backdrop-blur sm:-mx-6 sm:px-6",
          )}
        >
          <span className="text-xs text-fg-muted">{changed}</span>
          {d.error && (
            <span role="alert" className="text-sm font-medium text-bad">
              {t("errorSave")}: {apiErrorText(d.error)}
            </span>
          )}
          {d.savedAt && !d.dirty && (
            <span role="status" className="inline-flex items-center gap-1 text-sm font-medium text-ok">
              <Check aria-hidden className="size-4" />
              {t("saved")}
            </span>
          )}
          {admin && (
            <span className="ms-auto flex items-center gap-2">
              {d.dirty && <span className="text-sm text-warn">{t("unsaved")}</span>}
              <Button type="button" variant="ghost" disabled={!d.dirty || d.saving} onClick={d.discard}>
                {t("discard")}
              </Button>
              <Button type="submit" variant="primary" disabled={!d.dirty} loading={d.saving}>
                {t("save")}
              </Button>
            </span>
          )}
        </div>
      </form>

      <ConfirmDialog
        open={!!d.conflict}
        title={t("conflictTitle")}
        confirmLabel={t("conflictOverwrite")}
        cancelLabel={t("cancel")}
        secondaryAction={{ label: t("conflictLoad"), onClick: d.loadTheirs }}
        onConfirm={d.overwrite}
        onCancel={d.closeConflict}
      >
        {d.conflict && <p className="text-fg-muted">{t("conflictBody", { who: d.conflict.updated_by, version: d.conflict.version })}</p>}
      </ConfirmDialog>
    </>
  );
}
