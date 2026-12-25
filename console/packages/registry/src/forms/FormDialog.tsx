import type { FormEvent } from "react";
import { useT } from "@openkaldera/i18n";
import { registryMessages } from "../messages";
import { Dialog, Drawer } from "@openkaldera/ui";
import { Button, ErrorState } from "@openkaldera/ui";

/**
 * Shared shell for every registry form: a dialog, an error area, and submit and cancel buttons. `panel` shows it
 * as a side panel instead, so the list or map it was opened from stays in view (editing places and links).
 */
export function FormDialog({
  open,
  title,
  description,
  onClose,
  onSubmit,
  pending,
  error,
  submitLabel,
  panel = false,
  children,
}: {
  open: boolean;
  title: string;
  description?: string;
  onClose: () => void;
  onSubmit: (e: FormEvent) => void;
  pending: boolean;
  error: unknown;
  submitLabel: string;
  panel?: boolean;
  children: React.ReactNode;
}) {
  const t = useT(registryMessages);
  const buttons = (
    <>
      <Button variant="ghost" onClick={onClose}>{t("cancel")}</Button>
      <Button type="submit" form="registry-form" variant="primary" loading={pending}>
        {submitLabel}
      </Button>
    </>
  );
  if (panel) {
    return (
      <Drawer open={open} title={title} onClose={onClose} width="34rem">
        <div className="px-5 pt-5 text-left">
          {description && <p className="mb-5 text-sm text-fg-muted">{description}</p>}
          <form id="registry-form" onSubmit={onSubmit} className="flex flex-col gap-5">
            {children}
            {error ? <ErrorState error={error} /> : null}
            <div className="sticky bottom-0 -mx-5 mt-2 flex justify-end gap-2 border-t border-line bg-surface px-5 py-3">{buttons}</div>
          </form>
        </div>
      </Drawer>
    );
  }
  return (
    <Dialog
      open={open}
      title={title}
      description={description}
      onClose={onClose}
      footer={buttons}
    >
      <form id="registry-form" onSubmit={onSubmit} className="flex flex-col gap-5 text-left" noValidate={false}>
        {children}
        {error ? <ErrorState error={error} /> : null}
      </form>
    </Dialog>
  );
}
