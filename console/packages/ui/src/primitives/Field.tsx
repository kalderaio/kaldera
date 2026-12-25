import { clsx } from "clsx";
import { AlertCircle } from "lucide-react";
import { cloneElement, isValidElement, useId } from "react";
import type { ReactElement, ReactNode } from "react";

type Described = { id?: string; "aria-describedby"?: string; "aria-invalid"?: boolean | "true" | "false" };

/**
 * Gives a single control element an id (its own, if set) and links description ids and the invalid state to it.
 * Returns the id for the label's htmlFor, or null when children is not one element.
 */
export function describeControl(
  children: ReactNode,
  fallbackId: string,
  ids: (string | false | undefined | null)[],
  invalid: boolean,
): [ReactNode, string | null] {
  if (!isValidElement<Described>(children)) return [children, null];
  const el = children as ReactElement<Described>;
  const id = el.props.id ?? fallbackId;
  const describedBy = clsx(el.props["aria-describedby"], ...ids) || undefined;
  return [cloneElement(el, { id, "aria-describedby": describedBy, "aria-invalid": invalid ? true : el.props["aria-invalid"] }), id];
}

export function FieldError({ id, children }: { id: string; children: ReactNode }) {
  return (
    <span id={id} role="alert" className="flex items-start gap-1 text-xs font-medium text-bad">
      <AlertCircle aria-hidden className="mt-px size-3.5 shrink-0" />
      <span className="min-w-0 break-words">{children}</span>
    </span>
  );
}

/**
 * A labelled form control (WCAG 1.3.1, 3.3.1, 3.3.2). The label names only the control: the hint and the error sit
 * outside it and are linked with aria-describedby, so they are read once as a description and never become part of
 * the name; an error also sets aria-invalid.
 */
export function Field({ label, hint, error, children }: { label: string; hint?: string; error?: string | null; children: ReactNode }) {
  const id = useId();
  const [control, controlId] = describeControl(children, `${id}-control`, [hint && `${id}-hint`, error && `${id}-error`], Boolean(error));
  return (
    <div className="flex min-w-0 flex-col gap-[var(--d-label-gap)]">
      {controlId ? (
        <>
          <label htmlFor={controlId} className="text-xs font-medium text-fg">
            {label}
          </label>
          {control}
        </>
      ) : (
        <label className="flex flex-col gap-[var(--d-label-gap)]">
          <span className="text-xs font-medium text-fg">{label}</span>
          {control}
        </label>
      )}
      {hint && (
        <span id={`${id}-hint`} className="text-xs text-fg-muted">
          {hint}
        </span>
      )}
      {error && <FieldError id={`${id}-error`}>{error}</FieldError>}
    </div>
  );
}

/**
 * Focus for text fields and selects: the border turns accent and a 1 px accent ring sits outside it, so a 2 px
 * accent edge follows the field's rounded shape (no square outline box around a rounded field).
 */
export const fieldFocusClass = "focus-visible:outline-none focus-visible:border-accent focus-visible:ring-1 focus-visible:ring-accent";

const fieldLook = clsx(
  "min-w-0 rounded-control border border-control bg-surface text-fg tabular-nums placeholder:text-fg-subtle transition-colors",
  "hover:border-fg-muted",
  fieldFocusClass,
  "aria-[invalid=true]:border-bad aria-[invalid=true]:hover:border-bad aria-[invalid=true]:focus-visible:ring-bad",
  "disabled:cursor-not-allowed disabled:bg-surface-2 disabled:text-fg-muted disabled:hover:border-control",
);

/** A field's look without its width, for a select that sizes to its options. */
export const fieldClass = clsx("h-[var(--d-control)] px-[var(--d-field-x)] text-sm", fieldLook);

/** The 28 px, text-xs field of toolbars and docks, the height of an xs button. */
export const fieldClassXs = clsx("h-7 px-2 text-xs", fieldLook);

/** Text fields and selects: 32 px (28 px on a compact page), the height of a small button beside them. */
export const inputClass = `${fieldClass} w-full`;
