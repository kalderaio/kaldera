import { clsx } from "clsx";
import { Loader2 } from "lucide-react";
import { forwardRef, useId } from "react";
import type { ButtonHTMLAttributes, MouseEvent } from "react";
import type { LucideIcon } from "lucide-react";

/**
 * What a button is for, from most to least emphasis:
 *   primary      the one main action of a view (Save, Create, Send). At most one per view.
 *   secondary    every other action; the default. Neutral, so the primary stands out.
 *   ghost        low emphasis: toolbars, table rows, icon buttons, Cancel in a dialog.
 *   link         navigation that reads as text.
 *   danger       an action that destroys something and asks first (Delete in a row or a header).
 *   destructive  the solid confirmation of that action, inside the dialog that asks.
 */
export type ButtonVariant = "primary" | "secondary" | "ghost" | "link" | "danger" | "destructive";

/**
 * xs 28 px (toolbars and docks), sm 32 px (the height of text fields and selects, for buttons beside them), md 36 px,
 * lg 44 px (the touch target). On a compact page sm and md are 28 px and icon buttons 24 px; lg stays.
 */
export type ButtonSize = "xs" | "sm" | "md" | "lg";

export type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: ButtonVariant;
  size?: ButtonSize;
  /** Spinner and busy while an action runs: the button keeps focus but ignores clicks and form submits. */
  loading?: boolean;
  /**
   * Why the button cannot be used now. The button stays focusable (aria-disabled) so keyboard and screen reader
   * users reach the reason, which is linked with aria-describedby and shown as a tooltip.
   */
  disabledReason?: string;
  /** Square, for an icon without text (the spinner replaces it while loading); prefer IconButton, which also requires the label. */
  iconOnly?: boolean;
};

/** Button classes, for links that act as buttons. */
export function buttonClass(variant: ButtonVariant = "secondary", size: ButtonSize = "md", iconOnly = false): string {
  const v = variant;
  return clsx(
    "inline-flex select-none items-center justify-center gap-2 whitespace-nowrap rounded-control font-medium transition-colors",
    "disabled:cursor-not-allowed disabled:opacity-50 aria-disabled:cursor-not-allowed aria-disabled:opacity-50",
    iconOnly && { xs: "size-6", sm: "size-[var(--d-icon)]", md: "size-[var(--d-button)]", lg: "size-11" }[size],
    !iconOnly &&
      v !== "link" &&
      {
        xs: "h-7 gap-1.5 px-2.5 text-xs",
        sm: "h-[var(--d-control)] px-[min(0.75rem,var(--d-button-x))] text-sm",
        md: "h-[var(--d-button)] px-[var(--d-button-x)] text-sm",
        lg: "h-11 px-5 text-base",
      }[size],
    v === "primary" && "bg-accent text-accent-fg shadow-button hover:bg-accent-strong active:bg-accent",
    v === "secondary" && "border border-control bg-surface text-fg shadow-xs hover:border-fg-subtle hover:bg-surface-2",
    v === "ghost" && "text-fg-muted hover:bg-surface-2 hover:text-fg",
    v === "link" && "min-h-6 px-1 text-sm text-link underline-offset-2 hover:underline",
    v === "danger" && "border border-bad/45 bg-surface text-bad shadow-xs hover:border-bad hover:bg-bad-soft",
    v === "destructive" && "bg-bad text-bad-fg shadow-button hover:bg-bad-strong active:bg-bad",
  );
}

/** For a link that acts as a button: the button's look at the page's button height (--d-button). */
export function linkButtonClass(variant: ButtonVariant = "secondary"): string {
  if (variant === "link")
    return "inline-flex h-[var(--d-button)] select-none items-center gap-2 whitespace-nowrap rounded-control px-[var(--d-button-x)] text-sm font-medium text-link hover:bg-surface-2";
  return buttonClass(variant, "md");
}

/** A tooltip naming an action and its keyboard shortcut: "Fit window (F)". */
export function shortcutTip(label: string, shortcut: string): string {
  return `${label} (${shortcut})`;
}

/** Button: one primary per view; secondary is the default. The focus ring comes from styles.css. */
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = "secondary", size = "md", loading, disabledReason, iconOnly, className, children, disabled, onClick, title, ...props },
  ref,
) {
  const reasonId = useId();
  const square = iconOnly ?? false;
  const inert = Boolean(loading || (disabledReason && disabled));
  const describedBy = clsx(props["aria-describedby"], inert && disabledReason && reasonId) || undefined;
  const guard = (e: MouseEvent<HTMLButtonElement>) => {
    if (inert) {
      e.preventDefault();
      return;
    }
    onClick?.(e);
  };
  return (
    <>
      <button
        ref={ref}
        type="button"
        {...props}
        onClick={guard}
        disabled={inert ? undefined : disabled}
        aria-disabled={inert || undefined}
        aria-busy={loading || undefined}
        aria-describedby={describedBy}
        title={title ?? (inert && disabledReason ? disabledReason : undefined)}
        className={clsx(buttonClass(variant, size, square), className)}
      >
        {loading && <Loader2 aria-hidden className="size-4 shrink-0 animate-spin motion-reduce:animate-none" />}
        {!(loading && square) && children}
      </button>
      {inert && disabledReason && (
        <span id={reasonId} hidden>
          {disabledReason}
        </span>
      )}
    </>
  );
});

/**
 * A button that shows only an icon. The label is required: it names the button and is its tooltip, with the
 * `shortcut` after it, except while disabled with a `disabledReason`, when the tooltip shows the reason.
 */
export const IconButton = forwardRef<
  HTMLButtonElement,
  Omit<ButtonProps, "children" | "aria-label"> & { label: string; icon: LucideIcon; variant?: "ghost" | "secondary" | "danger"; shortcut?: string }
>(function IconButton({ label, icon: Icon, variant = "ghost", size = "sm", shortcut, className, ...props }, ref) {
  return (
    <Button
      ref={ref}
      {...props}
      variant={variant}
      size={size}
      iconOnly
      aria-label={label}
      title={props.title ?? (props.disabled && props.disabledReason ? props.disabledReason : shortcut ? shortcutTip(label, shortcut) : label)}
      className={className}
    >
      <Icon aria-hidden className="size-4" />
    </Button>
  );
});
