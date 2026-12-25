import { forwardRef, useId, useState, type InputHTMLAttributes } from "react";
import { clsx } from "clsx";
import { Eye, EyeOff } from "lucide-react";
import { format } from "@openkaldera/i18n";
import { uiMessages } from "./messages";
import { inputClass } from "./primitives";

/**
 * A password input with a button that shows or hides what was typed. Aria props given by `Field` (described-by,
 * invalid) reach the input itself, so it can be a Field's direct child like a plain input. Masked by default, never
 * spell-checked (which would send the text to a spelling service) and never auto-capitalised.
 */
export const PasswordInput = forwardRef<HTMLInputElement, Omit<InputHTMLAttributes<HTMLInputElement>, "type">>(function PasswordInput(
  { className, id, autoComplete = "current-password", ...props },
  ref,
) {
  const [shown, setShown] = useState(false);
  const ownId = useId();
  const inputId = id ?? ownId;
  const label = format(uiMessages, "showPassword");
  const Icon = shown ? EyeOff : Eye;
  return (
    <span className="relative block">
      <input
        ref={ref}
        id={inputId}
        autoComplete={autoComplete}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        {...props}
        type={shown ? "text" : "password"}
        className={clsx(inputClass, "pe-10", className)}
      />
      <button
        type="button"
        data-compact
        onClick={() => setShown((v) => !v)}
        aria-label={label}
        aria-pressed={shown}
        aria-controls={inputId}
        title={format(uiMessages, shown ? "hidePassword" : "showPassword")}
        className="absolute inset-y-0 end-0 flex w-9 items-center justify-center rounded-e-lg text-fg-muted hover:text-fg focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
      >
        <Icon aria-hidden className="size-4" />
      </button>
    </span>
  );
});
