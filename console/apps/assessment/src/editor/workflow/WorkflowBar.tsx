/** The report's status and the actions valid for it and the user's rights; actions shown but refused say why. */
import { Link } from "react-router";
import { Printer } from "lucide-react";
import { useT } from "@openkaldera/app-sdk";
import { Button, buttonClass } from "@openkaldera/ui";
import type { Step } from "../../api/assessments";
import type { Assessment } from "../../api/schemas";
import { assessmentMessages } from "../../messages";
import { StatusPill } from "../../shared/pills";
import type { Actions } from "./actions";

export function WorkflowBar({ a, actions, dirty, busy, onSave, onStep, printHref, problem }: { a: Assessment; actions: Actions; dirty: boolean; busy: string | null; onSave: () => void; onStep: (s: Step) => void; printHref: string; problem: string | null }) {
  const t = useT(assessmentMessages);
  return (
    <div className="sticky bottom-0 z-10 -mx-4 mt-6 flex flex-wrap items-center gap-3 border-t border-line bg-surface/95 px-4 py-3 shadow-[0_-4px_12px_rgb(0_0_0/0.04)] backdrop-blur sm:-mx-6 sm:px-6">
      <StatusPill status={a.status} />
      <span className="text-xs text-fg-muted">{t("versionN", { n: a.version })}</span>
      {dirty && <span role="status" className="text-xs font-semibold text-warn">{t("unsaved")}</span>}
      {problem && <span role="status" className="text-xs font-medium text-bad">{problem}</span>}
      <span className="ms-auto flex flex-wrap items-center gap-2">
        <Link to={printHref} className={buttonClass("ghost", "sm")}>
          <Printer aria-hidden className="size-4" />
          {t("actPrint")}
        </Link>
        {actions.save && (
          <Button size="sm" variant="secondary" disabled={!dirty || !!busy} loading={busy === "save"} onClick={onSave}>{t("actSave")}</Button>
        )}
        {actions.submit && (
          <Button size="sm" variant="primary" disabled={!!busy || !!problem} onClick={() => onStep("submit")}>{t("actSubmit")}</Button>
        )}
        {actions.return && (
          <Button size="sm" variant="secondary" disabled={!!busy} onClick={() => onStep("return")}>{t("actReturn")}</Button>
        )}
        {(actions.publish || actions.publishBlocked) && (
          <Button size="sm" variant="primary" disabled={!!busy || !actions.publish || !!problem} title={actions.publishBlocked ? t("ownReportBlocked") : undefined} onClick={() => onStep("publish")}>
            {t("actPublish")}
          </Button>
        )}
        {actions.withdraw && (
          <Button size="sm" variant="danger" disabled={!!busy} onClick={() => onStep("withdraw")}>{t("actWithdraw")}</Button>
        )}
      </span>
      {actions.publishBlocked && <p className="w-full text-end text-xs text-fg-muted">{t("ownReportBlocked")}</p>}
    </div>
  );
}
