import { useId, type FormEvent, type ReactNode } from "react";
import { Button, Dialog } from "@openkaldera/ui";
import { useDT } from "./frame";

/** A dialog holding one form: submit and cancel in the footer, the service's refusal above them. */
export function FormDialog({ open, title, description, submitLabel, pending, error, onClose, onSubmit, children }: { open: boolean; title: string; description?: string; submitLabel: string; pending: boolean; error: unknown; onClose: () => void; onSubmit: () => void; children: ReactNode }) {
  const t = useDT();
  const id = useId();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    onSubmit();
  };
  return (
    <Dialog
      open={open}
      title={title}
      description={description}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>{t("cancel")}</Button>
          <Button type="submit" form={id} variant="primary" loading={pending}>{submitLabel}</Button>
        </>
      }
    >
      <form id={id} onSubmit={submit} className="flex flex-col gap-4" noValidate>
        {children}
        {error ? (
          <p role="alert" className="rounded-md bg-bad-soft px-3 py-2 text-sm text-bad">
            {error instanceof Error ? error.message : String(error)}
          </p>
        ) : null}
      </form>
    </Dialog>
  );
}
