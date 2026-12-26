import { forwardRef, useState, type InputHTMLAttributes } from "react";
import { clsx } from "clsx";

type Props = Omit<InputHTMLAttributes<HTMLInputElement>, "type" | "value" | "onChange" | "maxLength" | "pattern"> & {
  length?: number;
  value: string;
  onChange: (digits: string) => void;
  /** Called once when the last digit is typed, pasted or autofilled. */
  onComplete?: (digits: string) => void;
};

/**
 * A one-time code, drawn as one box per digit. It is a single input under the drawn boxes, so pasting, a phone's
 * autofill, password managers and screen readers treat it as one field.
 */
export const CodeInput = forwardRef<HTMLInputElement, Props>(function CodeInput({ length = 6, value, onChange, onComplete, className, disabled, onFocus, onBlur, ...props }, ref) {
  const [focused, setFocused] = useState(false);
  const invalid = props["aria-invalid"] === true || props["aria-invalid"] === "true";
  const active = Math.min(value.length, length - 1);
  return (
    <span className={clsx("relative block w-full", className)}>
      <span aria-hidden className="flex gap-2">
        {Array.from({ length }, (_, i) => (
          <span
            key={i}
            className={clsx(
              "flex h-12 min-w-0 flex-1 items-center justify-center rounded-control border text-xl font-semibold tabular-nums transition-colors",
              disabled ? "bg-surface-2 text-fg-muted" : "bg-surface text-fg",
              invalid ? "border-bad" : focused && i === active ? "border-accent ring-1 ring-accent" : "border-control",
              i * 2 === length && "ms-2",
            )}
          >
            {value[i] ?? (focused && i === active && <span className="h-5 w-px animate-pulse bg-fg" />)}
          </span>
        ))}
      </span>
      <input
        ref={ref}
        autoComplete="one-time-code"
        {...props}
        type="text"
        inputMode="numeric"
        pattern={`[0-9]{${length}}`}
        disabled={disabled}
        value={value}
        onChange={(e) => {
          const digits = e.target.value.replace(/\D/g, "").slice(0, length);
          onChange(digits);
          if (digits.length === length && digits !== value) onComplete?.(digits);
        }}
        onSelect={(e) => {
          // The drawn caret is always after the last digit, so the real one is kept there too.
          const el = e.currentTarget;
          if (el.selectionStart === el.selectionEnd && el.selectionStart !== el.value.length) el.setSelectionRange(el.value.length, el.value.length);
        }}
        onFocus={(e) => {
          setFocused(true);
          onFocus?.(e);
        }}
        onBlur={(e) => {
          setFocused(false);
          onBlur?.(e);
        }}
        className="absolute inset-0 size-full cursor-text border-0 bg-transparent text-base text-transparent caret-transparent outline-none selection:bg-transparent autofill:[-webkit-text-fill-color:transparent] autofill:[transition:background-color_99999s] disabled:cursor-not-allowed"
      />
    </span>
  );
});
