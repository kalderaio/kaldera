/** What the top bar and the window title will read, drawn in the console's own chrome colours. */
import { useT } from "@kalderaio/app-sdk";
import { Logo } from "@kalderaio/ui";
import { settingsMessages } from "../messages";

export function TopBarPreview({ name, shortName, label }: { name: string; shortName: string; label: string }) {
  const t = useT(settingsMessages);
  const short = shortName || name;
  return (
    <figure aria-label={label} className="overflow-hidden rounded-lg border border-line">
      <div className="flex h-9 items-center gap-2 bg-chrome px-3 text-chrome-fg">
        <Logo size={18} decorative />
        <span className="text-xs font-semibold">kaldera</span>
        {short && <span className="truncate border-s border-chrome-line ps-2 text-xs font-medium text-chrome-muted">{short}</span>}
      </div>
      <figcaption className="truncate bg-surface-2 px-3 py-1.5 text-xs text-fg-muted">
        {t("windowTitle", { page: t("navOverview"), site: short || "kaldera" })}
      </figcaption>
    </figure>
  );
}
