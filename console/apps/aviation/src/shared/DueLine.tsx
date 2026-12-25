import { clsx } from "clsx";
import type { VolcanoState } from "../api/schemas";
import type { CodeOrNil } from "../model/vona";
import { fmt, useAT } from "../text";
import { useCodeName } from "./codes";

/** When the next notice is due and why, coloured by how close it is. */
export function DueLine({ due, code }: { due: VolcanoState["due"]; code: CodeOrNil }) {
  const t = useAT();
  const name = useCodeName();
  if (due.state === "none") return <span className="text-fg-muted">{t("dueNone")}</span>;
  if (!due.due_at) return <span className="text-fg-muted">{t("dueOnChange", { code: name(code) })}</span>;
  const when = fmt.ago(due.due_at);
  const why = due.reason === "eruption" ? t("dueWhyEruption") : due.reason === "next_by" ? t("dueWhyPromised") : t("dueWhyInterval", { code: name(code) });
  return (
    <span className={clsx("font-medium", due.state === "overdue" ? "text-bad" : due.state === "soon" ? "text-warn" : "text-fg")}>
      {due.state === "overdue" ? t("dueOverdue", { when }) : t("dueAt", { when })}
      <span className="block text-xs font-normal text-fg-muted">
        {why} · {fmt.dateTime(due.due_at)}
      </span>
    </span>
  );
}
