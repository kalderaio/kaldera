/** Starting a report. A daily or weekly report that already exists for the period opens instead of failing. */
import { useEffect, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import clsx from "clsx";
import { CalendarDays, CalendarRange, Sparkles } from "lucide-react";
import { useT } from "@openkaldera/app-sdk";
import { VolcanoMissing } from "@openkaldera/registry";
import { AssistantDraftNotice, useAssistantDraft, withAssistantDraft } from "@openkaldera/sdk";
import { Button, Card, EmptyState, ErrorState, inputClass, Loading, PageHeader } from "@openkaldera/ui";
import { zoneLabel } from "@openkaldera/wavecharts";
import { AlreadyExists, createAssessment } from "../api/assessments";
import type { Kind } from "../api/schemas";
import { assessmentMessages } from "../messages";
import { startFromDraft } from "../shared/assistantDraft";
import { useAppPath, useRights, useVolcano } from "../shared/context";
import { addDays, checkPeriod, defaultPeriod, SPECIAL_MAX_DAYS, spanDays, zonedDate } from "../shared/period";

const CARDS = [
  { kind: "daily", icon: CalendarDays, title: "kindDaily", body: "kindDailyBody" },
  { kind: "weekly", icon: CalendarRange, title: "kindWeekly", body: "kindWeeklyBody" },
  { kind: "special", icon: Sparkles, title: "kindSpecial", body: "kindSpecialBody" },
] as const;

export function NewPage() {
  const t = useT(assessmentMessages);
  const navigate = useNavigate();
  const path = useAppPath();
  const { query, volcano, missing, tz } = useVolcano();
  const rights = useRights();
  const [kind, setKind] = useState<Kind>("daily");
  const [period, setPeriod] = useState(() => defaultPeriod("daily", tz));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [, setParams] = useSearchParams();
  const assistant = useAssistantDraft("assessment");
  const applied = useRef(false);
  // The volcano's zone arrives with the volcanoes: the default period follows it.
  useEffect(() => setPeriod(defaultPeriod(kind, tz)), [tz]); // eslint-disable-line react-hooks/exhaustive-deps
  // An assistant draft chooses the volcano, then the kind and period in its zone; the person still starts the report.
  useEffect(() => {
    const d = assistant.draft;
    if (!d || applied.current || !query.data) return;
    const want = query.data.find((v) => v.id === d.fields.volcano)?.id;
    if (want && volcano?.id !== want) {
      setParams(
        (p) => {
          const next = new URLSearchParams(p);
          next.set("volcano", want);
          return next;
        },
        { replace: true },
      );
      return;
    }
    applied.current = true;
    const start = startFromDraft(d.fields, tz);
    if (start) {
      setKind(start.kind);
      setPeriod(start.period);
    }
  }, [assistant.draft, query.data, volcano?.id, tz]); // eslint-disable-line react-hooks/exhaustive-deps

  if (query.isPending) return <Loading />;
  if (query.isError) return <ErrorState error={query.error} onRetry={() => query.refetch()} />;
  if (missing) return <VolcanoMissing volcano={missing} app={t("appName")} headingLevel={1} />;
  if (!volcano) return <EmptyState headingLevel={1} title={t("noVolcano")} description={t("noVolcanoBody")} />;

  const today = zonedDate(Date.now(), tz);
  const problem = checkPeriod(kind, period.from, period.to, tz);
  const choose = (k: Kind) => {
    setKind(k);
    setPeriod(defaultPeriod(k, tz));
  };
  const carry = assistant.draft ? assistant.id : null;
  const submit = async () => {
    if (problem) return;
    setBusy(true);
    setError(null);
    try {
      const a = await createAssessment({ volcano: volcano.id, kind, period_start: period.from, ...(kind === "special" ? { period_end: period.to } : {}) });
      navigate(withAssistantDraft(path(`reports/${a.id}`), carry));
    } catch (e) {
      if (e instanceof AlreadyExists) navigate(withAssistantDraft(path(`reports/${e.existingId}`), carry));
      else setError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <PageHeader title={t("newTitle")} description={t("newDescription", { volcano: volcano.display_name, zone: zoneLabel(tz) })} />
      {assistant.id && (
        <div className="mb-4 max-w-3xl">
          <AssistantDraftNotice state={assistant} />
        </div>
      )}
      {!rights.pending && !rights.write && <p className="mb-4 rounded-lg bg-warn-soft px-3 py-2 text-sm text-warn">{t("needWrite")}</p>}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
        className="flex max-w-3xl flex-col gap-5"
      >
        <fieldset>
          <legend className="type-eyebrow mb-2">{t("newKind")}</legend>
          <div role="radiogroup" aria-label={t("newKind")} className="grid gap-3 sm:grid-cols-3">
            {CARDS.map((c) => {
              const on = kind === c.kind;
              return (
                <button
                  key={c.kind}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  onClick={() => choose(c.kind)}
                  className={clsx("flex flex-col items-start gap-2 rounded-xl border p-4 text-start transition-colors", on ? "border-accent bg-accent-soft" : "border-line bg-surface hover:bg-surface-2")}
                >
                  <c.icon aria-hidden className={clsx("size-5", on ? "text-accent" : "text-fg-muted")} />
                  <span className="text-sm font-semibold text-fg">{t(c.title)}</span>
                  <span className="text-xs text-fg-muted">{t(c.body)}</span>
                </button>
              );
            })}
          </div>
        </fieldset>

        <Card className="p-4">
          <div className="flex flex-wrap items-end gap-3">
            {kind === "daily" ? (
              <label className="text-sm">
                <span className="type-eyebrow mb-1 block">{t("newDay")}</span>
                <input type="date" className={inputClass.replace("w-full", "w-auto")} value={period.from} max={today} onChange={(e) => setPeriod({ from: e.target.value, to: e.target.value })} required />
              </label>
            ) : kind === "weekly" ? (
              <label className="text-sm">
                <span className="type-eyebrow mb-1 block">{t("newWeekEnding")}</span>
                <input type="date" className={inputClass.replace("w-full", "w-auto")} value={period.to} max={today} onChange={(e) => setPeriod({ from: addDays(e.target.value, -6), to: e.target.value })} required />
              </label>
            ) : (
              <>
                <label className="text-sm">
                  <span className="type-eyebrow mb-1 block">{t("filterFrom")}</span>
                  <input type="date" className={inputClass.replace("w-full", "w-auto")} value={period.from} max={today} onChange={(e) => setPeriod((p) => ({ ...p, from: e.target.value }))} required />
                </label>
                <label className="text-sm">
                  <span className="type-eyebrow mb-1 block">{t("filterTo")}</span>
                  <input type="date" className={inputClass.replace("w-full", "w-auto")} value={period.to} min={period.from} max={today} onChange={(e) => setPeriod((p) => ({ ...p, to: e.target.value }))} required />
                </label>
              </>
            )}
            <p role="status" className={clsx("pb-1.5 text-sm", problem ? "text-bad" : "text-fg-muted")}>
              {problem === "future"
                ? t("periodFuture")
                : problem === "order"
                  ? t("periodOrder")
                  : problem === "tooLong"
                    ? t("periodTooLong", { max: SPECIAL_MAX_DAYS })
                    : problem
                      ? t("periodInvalid")
                      : t("periodSummary", { from: period.from, to: period.to, days: spanDays(period.from, period.to), zone: zoneLabel(tz) })}
            </p>
          </div>
        </Card>

        {error ? <ErrorState error={error} /> : null}
        <div>
          <Button type="submit" variant="primary" disabled={!!problem || busy || !rights.write}>{t("newCreate")}</Button>
        </div>
      </form>
    </>
  );
}
