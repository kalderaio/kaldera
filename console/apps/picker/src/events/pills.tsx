/** An event's status and type as small pills. */
import clsx from "clsx";
import { useT } from "@openkaldera/app-sdk";
import { pickerMessages } from "../messages";
import { labelColor } from "../shared/labelColor";

export function StatusPill({ status }: { status: string }) {
  const t = useT(pickerMessages);
  const tone =
    status === "final" || status === "reviewed"
      ? "bg-ok-soft text-ok"
      : status === "rejected"
        ? "bg-bad-soft text-bad"
        : status === "preliminary"
          ? "bg-warn-soft text-warn"
          : "bg-accent-soft text-accent";
  return <span className={clsx("inline-flex h-5 items-center rounded-full px-2 text-xs font-semibold", tone)}>{t(`status.${status}` as "status.final")}</span>;
}

export function TypePill({ code, color, title }: { code: string; color: string; title?: string }) {
  return (
    <span title={title} className="inline-flex h-5 items-center rounded-full px-2 text-xs font-bold" style={{ backgroundColor: color, color: labelColor(color) }}>
      {code}
    </span>
  );
}
