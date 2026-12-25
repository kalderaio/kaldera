/** The workspace's one status line under both charts; it replaces a page header so the charts get the height. */
import type { ReactNode, RefObject } from "react";
import { Keyboard } from "lucide-react";
import { useShell, useT } from "@openkaldera/app-sdk";
import { pickerMessages } from "../../messages";

export function StatusBar({ hint, cursorRef, children }: { hint: string; cursorRef: RefObject<HTMLDivElement | null>; children: ReactNode }) {
  const t = useT(pickerMessages);
  const shell = useShell();
  return (
    <div className="relative flex h-7 shrink-0 items-center gap-[var(--d-gap)] border-t border-line bg-surface px-[var(--d-pad)] text-xs text-fg-muted max-lg:rounded-lg max-lg:border">
      <span className="min-w-0 truncate" title={hint}>{hint}</span>
      <div ref={cursorRef} aria-live="off" className="ms-auto shrink-0 truncate font-mono tabular-nums text-fg" />
      <span className="flex shrink-0 items-center gap-0.5 border-s border-line ps-2">
        {children}
        {shell.openHelp && (
          <button
            type="button"
            aria-label={t("shortcutsOpen")}
            title={t("shortcutsOpen")}
            onClick={shell.openHelp}
            className="inline-flex size-6 items-center justify-center rounded-md text-fg-subtle hover:bg-surface-2 hover:text-fg"
          >
            <Keyboard aria-hidden className="size-4" />
          </button>
        )}
      </span>
    </div>
  );
}
