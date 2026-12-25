/** The firing alerts as one icon in the status bar: coloured by the worst severity, with a count; it opens a list. */
import { useRef, useState } from "react";
import clsx from "clsx";
import { Bell } from "lucide-react";
import { Link } from "react-router";
import { useT } from "@openkaldera/app-sdk";
import { useAlerts } from "../../api";
import { SEVERITY_STYLE, formatMeasure, severityOf } from "../../alerts/format";
import { pickerMessages } from "../../messages";
import { Popover } from "../../shared/Popover";

export function AlertsIndicator({ volcano, href }: { volcano: string | null; href: string }) {
  const t = useT(pickerMessages);
  const firing = useAlerts(volcano, "firing");
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const list = firing.data ?? [];
  const worst = list.some((a) => severityOf(a.severity) === "critical") ? "critical" : list.some((a) => severityOf(a.severity) === "warning") ? "warning" : "info";
  const sev = SEVERITY_STYLE[worst];
  const label = list.length ? t("sbAlertsFiring", { count: list.length }) : t("sbAlertsNone");
  return (
    <>
      <button
        ref={button}
        type="button"
        aria-label={label}
        title={label}
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen((o) => !o)}
        className={clsx("relative inline-flex size-6 items-center justify-center rounded-md hover:bg-surface-2", list.length ? sev.text : "text-fg-subtle hover:text-fg")}
      >
        {list.length ? <sev.Icon aria-hidden className="size-4" /> : <Bell aria-hidden className="size-4" />}
        {list.length > 0 && (
          <span aria-hidden className={clsx("absolute -end-0.5 -top-0.5 min-w-4 rounded-full px-1 text-center text-xs font-bold leading-4 text-white", sev.bar)}>
            {list.length}
          </span>
        )}
      </button>
      <Popover open={open} onClose={() => setOpen(false)} anchor={button} placement="above" label={label} className="w-80 p-3">
        <p className={clsx("mb-2 text-sm font-semibold", list.length ? sev.text : "text-fg")}>{label}</p>
        {list.length > 0 && (
          <ul className="mb-3 space-y-1.5">
            {list.map((a) => {
              const s = SEVERITY_STYLE[severityOf(a.severity)];
              return (
                <li key={a.id} className="flex items-center gap-2 text-sm">
                  <span aria-hidden className={clsx("size-2 shrink-0 rounded-full", s.bar)} />
                  <span className="min-w-0 flex-1 truncate text-fg">{a.display_name}</span>
                  <span className="shrink-0 tabular-nums text-fg-muted">{formatMeasure(a.measure, a.value)}</span>
                </li>
              );
            })}
          </ul>
        )}
        <Link to={href} className="text-sm font-medium text-link underline-offset-2 hover:underline">
          {t("sbAlertsOpen")}
        </Link>
      </Popover>
    </>
  );
}
