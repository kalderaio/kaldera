import { clsx } from "clsx";
import { forwardRef, useId, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from "react";
import { describeControl, FieldError, fieldClass, fieldClassXs, inputClass } from "./primitives";
import { SEARCH_FROM, SearchSelect, type PickOption } from "./pick";

/** A labelled form control (children) with optional description, constraint and error text linked to it. */
export function FormField({
  label,
  description,
  constraintText,
  errorText,
  children,
  stretch,
}: {
  label: string;
  description?: ReactNode;
  constraintText?: ReactNode;
  errorText?: string | null;
  children: ReactNode;
  stretch?: boolean;
}) {
  const id = useId();
  const [control, controlId] = describeControl(
    children,
    `${id}-control`,
    [!!description && `${id}-desc`, !!constraintText && `${id}-constraint`, !!errorText && `${id}-error`],
    Boolean(errorText),
  );
  const labelText = <span className="text-sm font-semibold text-fg">{label}</span>;
  return (
    <div className={clsx("flex min-w-0 flex-col gap-1", !stretch && "max-w-xl")}>
      {controlId ? (
        <label htmlFor={controlId}>{labelText}</label>
      ) : (
        <label className="flex flex-col gap-1">
          {labelText}
          {control}
        </label>
      )}
      {description && (
        <span id={`${id}-desc`} className="text-xs text-fg-muted">
          {description}
        </span>
      )}
      {controlId && control}
      {constraintText && (
        <span id={`${id}-constraint`} className="text-xs text-fg-muted">
          {constraintText}
        </span>
      )}
      {errorText && <FieldError id={`${id}-error`}>{errorText}</FieldError>}
    </div>
  );
}

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement> & { invalid?: boolean }>(function Input(
  { className, invalid, type = "text", ...props },
  ref,
) {
  return <input ref={ref} type={type} aria-invalid={invalid || undefined} {...props} className={clsx(inputClass, className)} />;
});

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement> & { invalid?: boolean }>(function Textarea(
  { className, invalid, ...props },
  ref,
) {
  return <textarea ref={ref} aria-invalid={invalid || undefined} {...props} className={clsx(inputClass, "h-auto min-h-20 py-1.5", className)} />;
});

export type SelectOption = PickOption;

export const Select = forwardRef<
  HTMLSelectElement,
  SelectHTMLAttributes<HTMLSelectElement> & {
    options: SelectOption[];
    invalid?: boolean;
    placeholder?: string;
    /** auto sizes to the options, for a select in a filter row. */
    width?: "full" | "auto";
    /** xs: the 28 px, text-xs field of toolbars and docks. */
    fieldSize?: "sm" | "xs";
  }
>(function Select({ className, options, invalid, placeholder, width = "full", fieldSize = "sm", ...props }, ref) {
  if (options.length > SEARCH_FROM && !props.multiple && props.value !== undefined) {
    const { id, disabled, value, onChange, title } = props;
    return (
      <SearchSelect
        id={id}
        disabled={disabled}
        title={title}
        aria-label={props["aria-label"]}
        aria-labelledby={props["aria-labelledby"]}
        aria-describedby={props["aria-describedby"]}
        aria-invalid={invalid || (props["aria-invalid"] as boolean | undefined) || undefined}
        options={options}
        value={String(value)}
        onChange={onChange}
        placeholder={placeholder}
        width={width}
        fieldSize={fieldSize}
        className={className}
      />
    );
  }
  return (
    <select ref={ref} aria-invalid={invalid || undefined} {...props} className={clsx(fieldSize === "xs" ? fieldClassXs : fieldClass, width === "full" && "w-full", className)}>
      {placeholder !== undefined && (
        <option value="" disabled>
          {placeholder}
        </option>
      )}
      {options.map((o) => (
        <option key={o.value} value={o.value} disabled={o.disabled}>
          {o.label}
        </option>
      ))}
    </select>
  );
});

/** xs is the toolbar and dock size: 12 px text and a 14 px box, still a 24 px tall target. */
export function Checkbox({
  checked,
  onChange,
  children,
  disabled,
  size = "sm",
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  children: ReactNode;
  disabled?: boolean;
  size?: "sm" | "xs";
}) {
  return (
    <label className={clsx("inline-flex min-h-6 items-center text-fg", size === "xs" ? "gap-1.5 text-xs" : "gap-2 text-sm", disabled && "opacity-50")}>
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} className={clsx("shrink-0 accent-accent", size === "xs" ? "size-3.5" : "size-4")} />
      {children}
    </label>
  );
}

/**
 * An on/off switch. The whole row (track and label) is one button, so the label names it and is part of the
 * target; on touch screens the row grows to 44 px tall while the track keeps its size.
 */
export function Toggle({
  checked,
  onChange,
  children,
  disabled,
  description,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  children: ReactNode;
  disabled?: boolean;
  /** Linked with aria-describedby, e.g. why the switch is off limits. */
  description?: string;
}) {
  const id = useId();
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      aria-describedby={description ? id : undefined}
      title={description}
      onClick={() => onChange(!checked)}
      className="group inline-flex min-h-6 items-center gap-2 rounded-md text-sm text-fg disabled:opacity-50"
    >
      <span
        aria-hidden
        className={clsx(
          "relative h-5 w-9 shrink-0 rounded-full transition-colors",
          checked ? "bg-accent group-enabled:group-hover:bg-accent-strong" : "bg-control group-enabled:group-hover:bg-fg-muted",
        )}
      >
        <span
          className={clsx(
            "absolute start-0.5 top-0.5 size-4 rounded-full bg-accent-fg shadow-sm transition-transform",
            checked ? "translate-x-4 rtl:-translate-x-4" : "translate-x-0",
          )}
        />
      </span>
      <span>{children}</span>
      {description && (
        <span id={id} hidden>
          {description}
        </span>
      )}
    </button>
  );
}
