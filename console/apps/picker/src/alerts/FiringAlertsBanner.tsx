import clsx from "clsx";
import { Link } from "react-router";
import { useT } from "@openkaldera/app-sdk";
import { useAlerts } from "../api";
import { pickerMessages } from "../messages";
import { SEVERITY_STYLE, formatMeasure, severityOf } from "./format";

/** A strip on the Picker and Seismicity pages while any alert fires; it links to the Alerts page. */
export function FiringAlertsBanner({ volcano, href }: { volcano: string | null; href: string }) {
  const t = useT(pickerMessages);
  const firing = useAlerts(volcano, "firing");
  const list = firing.data ?? [];
  if (!list.length) return null;
  const worst = list.some((a) => severityOf(a.severity) === "critical") ? "critical" : list.some((a) => severityOf(a.severity) === "warning") ? "warning" : "info";
  const sev = SEVERITY_STYLE[worst];
  return (
    <div role="status" className={clsx("flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border px-3 py-2 text-sm", sev.box)}>
      <sev.Icon aria-hidden className={clsx("size-4", sev.text)} />
      <span className={clsx("font-semibold", sev.text)}>{t("bannerFiring", { count: list.length })}</span>
      <span className="min-w-0 truncate text-fg">{list.map((a) => `${a.display_name} (${formatMeasure(a.measure, a.value)})`).join(" · ")}</span>
      <Link to={href} className="ms-auto font-medium text-link underline-offset-2 hover:underline">
        {t("bannerOpen")}
      </Link>
    </div>
  );
}
