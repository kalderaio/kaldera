/** What the top bar and the window title will read, drawn in the console's own chrome colours. */
import { useT } from "@openkaldera/app-sdk";
import { Logo } from "@openkaldera/ui";
import { settingsMessages } from "../messages";

export function TopBarPreview({ name, shortName, label }: { name: string; shortName: string; label: string }) {
  const t = useT(settingsMessages);
  const site = shortName || name || "kaldera";
  return (
    <figure aria-label={label} className="overflow-hidden rounded-lg border border-line">
      <div className="flex h-9 items-center gap-2 bg-chrome px-3 text-chrome-fg">
        <Logo size={18} decorative />
        <span className="truncate text-xs font-semibold">{site}</span>
      </div>
      <figcaption className="truncate bg-surface-2 px-3 py-1.5 text-xs text-fg-muted">
        {t("windowTitle", { page: t("navOverview"), site })}
      </figcaption>
    </figure>
  );
}
