/** Quality flags in words: a severity badge, and a compact list for table cells. */
import { useT } from "@openkaldera/app-sdk";
import { Badge, FlagMark, StatusBadge } from "@openkaldera/ui";
import { streamHealthMessages } from "../messages";
import type { StreamFlag } from "../model";
import { kindName, SEV_KEY } from "./labels";

export function SeverityBadge({ severity }: { severity: string }) {
  const t = useT(streamHealthMessages);
  if (severity === "fault") return <StatusBadge status="stopped">{t("sevFault")}</StatusBadge>;
  if (severity === "warning") return <StatusBadge status="late">{t("sevWarning")}</StatusBadge>;
  return <Badge tone="info">{t("sevInfo")}</Badge>;
}

/** Flags in a table cell: mark and kind, most severe first. */
export function FlagList({ flags }: { flags: StreamFlag[] }) {
  const t = useT(streamHealthMessages);
  if (flags.length === 0) return null;
  return (
    <ul className="flex flex-col gap-0.5">
      {flags.map((f) => (
        <li key={f.kind} className="flex items-center gap-1.5 text-xs">
          <FlagMark severity={(f.severity as "fault" | "warning" | "info") in SEV_KEY ? (f.severity as "fault" | "warning" | "info") : "info"} size={8} />
          <span className="sr-only">{t(SEV_KEY[f.severity as keyof typeof SEV_KEY] ?? "sevInfo")}: </span>
          <span className={f.severity === "fault" ? "font-medium text-bad" : f.severity === "warning" ? "text-warn" : "text-fg-muted"}>{kindName(t, f.kind)}</span>
        </li>
      ))}
    </ul>
  );
}
