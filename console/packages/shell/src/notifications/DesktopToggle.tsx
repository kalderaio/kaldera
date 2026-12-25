import { BellOff, BellRing } from "lucide-react";
import { useT } from "@openkaldera/i18n";
import type { DesktopState } from "./browserNotify";
import { notificationMessages } from "./messages";

/** The panel's footer: whether desktop notifications are on, and the switch (which asks permission on click). */
export function DesktopToggle({ state, onToggle }: { state: DesktopState; onToggle: () => void }) {
  const t = useT(notificationMessages);
  const text = { on: t("desktopOn"), off: t("desktopOff"), blocked: t("desktopBlocked"), unsupported: t("desktopUnsupported") }[state];
  return (
    <div className="flex items-center gap-2 border-t border-line px-3 py-2 text-xs text-fg-muted">
      {state === "on" ? <BellRing aria-hidden className="size-4 shrink-0 text-accent" /> : <BellOff aria-hidden className="size-4 shrink-0" />}
      <span className="flex-1">{text}</span>
      {(state === "on" || state === "off") && (
        <button
          type="button"
          onClick={onToggle}
          className="shrink-0 rounded-md border border-line px-2 py-1 font-semibold text-fg hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-accent"
        >
          {state === "on" ? t("turnOff") : t("turnOn")}
        </button>
      )}
    </div>
  );
}
