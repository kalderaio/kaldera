import { useEffect, useState, type ReactNode } from "react";
import { AlertTriangle, Check, Copy } from "lucide-react";
import { format } from "@openkaldera/i18n";
import { uiMessages } from "./messages";
import { Button, type ButtonVariant } from "./primitives";

async function writeClipboard(text: string): Promise<boolean> {
  try {
    if (!navigator.clipboard) return false;
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * Copies text on click only, and says so for two seconds (or that it failed, where the clipboard is blocked).
 * `label` names what is copied, for screen readers; it should start with the visible word ("Copy token").
 */
export function CopyButton({ text, label, variant = "secondary" }: { text: string; label?: string; variant?: ButtonVariant }) {
  const [state, setState] = useState<"idle" | "done" | "failed">("idle");
  useEffect(() => {
    if (state === "idle") return;
    const id = setTimeout(() => setState("idle"), state === "failed" ? 4000 : 2000);
    return () => clearTimeout(id);
  }, [state]);
  const Icon = state === "done" ? Check : state === "failed" ? AlertTriangle : Copy;
  return (
    <>
      <Button size="sm" variant={variant} aria-label={label} onClick={async () => setState((await writeClipboard(text)) ? "done" : "failed")}>
        <Icon aria-hidden className="size-3.5" />
        {format(uiMessages, state === "done" ? "copied" : "copy")}
      </Button>
      <span role="status" className="sr-only">
        {state === "done" ? format(uiMessages, "copied") : state === "failed" ? format(uiMessages, "copyFailed") : ""}
      </span>
    </>
  );
}

/**
 * A secret shown once, such as a new token: a warning title, the value, and a copy button. Only the title is
 * announced; the secret itself is never put in a live region, a title or a label.
 */
export function OneTimeSecret({ title, secret, children }: { title: ReactNode; secret: string; children?: ReactNode }) {
  return (
    <div className="rounded-lg border border-warn/40 bg-warn-soft p-4 text-sm">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-3">
        <span role="status" className="font-medium text-fg">
          {title}
        </span>
        <CopyButton text={secret} />
      </div>
      <code translate="no" className="block select-all break-all rounded-md bg-surface p-2 font-mono text-xs text-fg">
        {secret}
      </code>
      {children}
    </div>
  );
}
