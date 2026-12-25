import { useT } from "@openkaldera/app-sdk";
import { formatDateTime } from "@openkaldera/i18n";
import { Badge } from "@openkaldera/ui";
import type { Site } from "@openkaldera/registry";
import { networkMessages } from "../messages";

/** "Retired" with the date and reason as a tooltip. */
export function RetiredBadge({ site }: { site: Site }) {
  const t = useT(networkMessages);
  if (!site.retired_at) return null;
  return (
    <span title={t("retiredTooltip", { when: formatDateTime(site.retired_at, { dateStyle: "medium" }), reason: site.retired_reason ?? "" })}>
      <Badge tone="neutral">{t("retired")}</Badge>
    </span>
  );
}
