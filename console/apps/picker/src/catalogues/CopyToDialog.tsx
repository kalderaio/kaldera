import { useState } from "react";
import { useNotify, useT } from "@openkaldera/app-sdk";
import { Button, Dialog, ErrorState, Field, Select } from "@openkaldera/ui";
import { MAIN, useCataloguesRights, useCopyToCatalogue } from "../api/catalogues";
import { pickerMessages } from "../messages";
import { catalogueName } from "./CatalogueSwitcher";
import { useCatalogueList } from "./useCurrentCatalogue";

/** Copies events into another catalogue the caller can pick in (never into main: events reach main by proposing). */
export function CopyToDialog({ open, onClose, events, from, onDone }: { open: boolean; onClose: () => void; events: string[]; from: string; onDone?: () => void }) {
  const t = useT(pickerMessages);
  const notify = useNotify();
  const { list } = useCatalogueList();
  const copy = useCopyToCatalogue();
  const candidates = list.filter((c) => c.id !== MAIN && c.id !== from);
  const rightsOf = useCataloguesRights(candidates);
  const targets = candidates.filter((c) => rightsOf(c).pick);
  const [target, setTarget] = useState("");
  const chosen = targets.find((c) => c.id === target)?.id ?? targets[0]?.id ?? "";
  const close = () => {
    copy.reset();
    onClose();
  };
  return (
    <Dialog
      open={open}
      onClose={close}
      title={t("copyToTitle")}
      description={t("copyToBody")}
      footer={
        <>
          <Button variant="ghost" onClick={close}>{t("cancel")}</Button>
          <Button
            variant="primary"
            loading={copy.isPending}
            disabled={!chosen}
            disabledReason={chosen ? undefined : t("copyNoTarget")}
            onClick={() =>
              copy.mutate(
                { target: chosen, request: { events } },
                {
                  onSuccess: (ids) => {
                    notify({ type: "success", header: t("copiedCount", { count: ids.length }), content: catalogueName(t, targets.find((c) => c.id === chosen)!) });
                    onDone?.();
                    close();
                  },
                },
              )
            }
          >
            {t("copyRun")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        {targets.length === 0 ? (
          <p className="text-sm text-fg-muted">{t("copyNoTarget")}</p>
        ) : (
          <Field label={t("copyTarget")}>
            <Select value={chosen} onChange={(e) => setTarget(e.target.value)} options={targets.map((c) => ({ value: c.id, label: `${c.display_name || c.id} · ${t(`kind_${c.kind}`)}` }))} />
          </Field>
        )}
        {copy.isError && <ErrorState error={copy.error} />}
      </div>
    </Dialog>
  );
}
