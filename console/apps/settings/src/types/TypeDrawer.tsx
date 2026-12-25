/** Adding or changing one event type in a side drawer, with a live preview; a type no event uses can be deleted. */
import { useEffect, useState } from "react";
import { Trash2 } from "lucide-react";
import { useT } from "@openkaldera/app-sdk";
import { apiErrorText } from "@openkaldera/sdk";
import { Button, ConfirmDialog, Dialog, Drawer, Field, Toggle, inputClass } from "@openkaldera/ui";
import { RESERVED_TYPE, useTypeMutations, type EventType } from "../api/eventTypes";
import { settingsMessages } from "../messages";
import { TypeChip } from "../shared/TypeChip";
import { ColorField, SUGGESTED } from "./ColorField";

const EMPTY: EventType = { code: "", name_en: "", name_id: "", color: SUGGESTED[3]!, observation: "", sort: 0, active: true };

export function TypeDrawer({ open, type, usage, onClose }: { open: boolean; type: EventType | null; usage: number; onClose: () => void }) {
  const t = useT(settingsMessages);
  const isNew = !type;
  const [form, setForm] = useState<EventType>(type ?? EMPTY);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const { save, remove } = useTypeMutations();
  useEffect(() => {
    if (open) {
      setForm(type ?? EMPTY);
      save.reset();
      remove.reset();
    }
  }, [open, type]); // eslint-disable-line react-hooks/exhaustive-deps

  const set = (p: Partial<EventType>) => setForm((f) => ({ ...f, ...p }));
  const reserved = form.code === RESERVED_TYPE;
  const code = form.code.toUpperCase() || "CODE";
  const error = save.error ?? remove.error;

  return (
    <Drawer open={open} title={isNew ? t("newType") : t("editType", { code: form.code })} onClose={onClose}>
      <form
        className="flex min-h-full flex-col"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate({ input: { ...form, code: form.code.trim().toUpperCase() }, isNew }, { onSuccess: onClose });
        }}
      >
        <div className="flex-1 space-y-4 p-5">
          {/* As the catalogue will draw it, on both themes. */}
          <div aria-label={t("preview")} className="grid grid-cols-2 overflow-hidden rounded-lg border border-line">
            <div className="flex items-center justify-center gap-2 bg-white py-3">
              <TypeChip code={code} color={form.color} size="md" muted={!form.active} />
            </div>
            <div className="flex items-center justify-center gap-2 bg-[#121419] py-3">
              <TypeChip code={code} color={form.color} size="md" muted={!form.active} />
            </div>
          </div>

          {isNew ? (
            <Field label={t("code")} hint={t("codeHint")}>
              <input className={`${inputClass} font-mono uppercase`} required maxLength={16} pattern="[A-Za-z][A-Za-z0-9_]{0,15}" value={form.code} onChange={(e) => set({ code: e.target.value.toUpperCase() })} />
            </Field>
          ) : (
            reserved && <p className="rounded-lg bg-surface-2 px-3 py-2 text-xs text-fg-muted">{t("reserved")}</p>
          )}
          <Field label={t("nameEn")}>
            <input className={inputClass} required maxLength={60} value={form.name_en} onChange={(e) => set({ name_en: e.target.value })} />
          </Field>
          <Field label={t("nameId")} hint={t("nameIdHint")}>
            <input className={inputClass} maxLength={60} value={form.name_id} onChange={(e) => set({ name_id: e.target.value })} />
          </Field>
          <ColorField label={t("color")} hint={t("colorHint")} value={form.color} onChange={(c) => set({ color: c })} />
          <Field label={t("observation")} hint={t("observationHint")}>
            <input className={`${inputClass} font-mono`} maxLength={40} pattern="[a-z_]*" value={form.observation} onChange={(e) => set({ observation: e.target.value })} />
          </Field>
          <Toggle checked={form.active} disabled={reserved} onChange={(v) => set({ active: v })}>
            {t("active")}
          </Toggle>
          {error && (
            <p role="alert" className="rounded-lg bg-bad-soft px-3 py-2 text-sm text-bad">
              {t("errorSave")}: {apiErrorText(error)}
            </p>
          )}
        </div>
        <div className="sticky bottom-0 flex items-center gap-2 border-t border-line bg-surface px-5 py-3">
          <Button type="submit" variant="primary" loading={save.isPending}>
            {t("save")}
          </Button>
          <Button type="button" variant="ghost" onClick={onClose}>
            {t("cancel")}
          </Button>
          {!isNew && !reserved && (
            <Button type="button" variant="danger" className="ms-auto" onClick={() => setConfirmDelete(true)}>
              <Trash2 aria-hidden className="size-4" />
              {t("delete")}
            </Button>
          )}
        </div>
      </form>

      {usage > 0 ? (
        <Dialog
          open={confirmDelete}
          size="sm"
          title={t("deleteTitle", { code: form.code })}
          onClose={() => setConfirmDelete(false)}
          footer={<Button onClick={() => setConfirmDelete(false)}>{t("cancel")}</Button>}
        >
          <p className="text-sm text-fg-muted">{t("deleteInUse", { count: usage })}</p>
        </Dialog>
      ) : (
        <ConfirmDialog
          open={confirmDelete}
          title={t("deleteTitle", { code: form.code })}
          description={t("deleteBody")}
          confirmLabel={t("delete")}
          cancelLabel={t("cancel")}
          busy={remove.isPending}
          onCancel={() => setConfirmDelete(false)}
          onConfirm={() =>
            remove.mutate(form.code, {
              onSettled: () => setConfirmDelete(false),
              onSuccess: onClose,
            })
          }
        />
      )}
    </Drawer>
  );
}
