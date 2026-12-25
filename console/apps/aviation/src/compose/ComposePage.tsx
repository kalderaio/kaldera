import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { Save, Send, ShieldCheck, Trash2 } from "lucide-react";
import { useNotify } from "@openkaldera/app-sdk";
import { AssistantDraftNotice, useAssistantDraft } from "@openkaldera/sdk";
import { Button, ConfirmDialog, ErrorState, Flashbar, Loading, PageHeader, useNow } from "@openkaldera/ui";
import { useDeleteNotice, useNotice, useNoticeAction, useNotices, useObservations, useRecipients, useSaveNotice, useSettings, useVolcanoStates } from "../api/hooks";
import { useAlertLevel, useLatestAssessment, useLatestEvent, useRegistryVolcanoes } from "../api/platform";
import type { Notice, Observation } from "../api/schemas";
import { dtg, issueNumber, render, settleActivity, subject, validate, blocking, type NoticeFields, type Problem } from "../model/vona";
import { usePerms } from "../shared/perms";
import { useCodeName } from "../shared/codes";
import { useAT } from "../text";
import { ap } from "../shared/paths";
import { fromObservation, fromRegistry, prefill } from "./prefill";
import { fromDraft } from "./draft";
import { Preview } from "./Preview";
import { PlumeProfile } from "../shared/PlumeProfile";
import { ActivitySection, CloudSection, CodeSection, EvidenceList, MessageSection, VolcanoSection } from "./sections";

const DAY = 86_400_000;

const SECTIONS: Record<string, string[]> = {
  code: ["current_code"],
  activity: ["activity", "last_emission_at", "onset_kind", "onset_at", "duration_kind", "duration_value"],
  cloud: ["cloud_kind", "cloud_height_m", "cloud_unit", "cloud_ref", "cloud_above", "height_source", "movement"],
  message: ["remarks", "svo", "contacts", "next_kind", "next_at"],
};
const sectionOf = (field: string) => Object.entries(SECTIONS).find(([, fs]) => fs.includes(field))?.[0] ?? "volcano";

export function ComposePage() {
  const t = useAT();
  const { id } = useParams();
  const [params] = useSearchParams();
  const notice = useNotice(id ?? null);
  const vols = useRegistryVolcanoes();
  const settings = useSettings();
  const states = useVolcanoStates();
  const assistant = useAssistantDraft("vona");
  const fromAssistant = !id && assistant.id ? assistant : null;

  if ((id && notice.isPending) || fromAssistant?.loading || vols.isPending || settings.isPending || states.isPending) return <Loading label={t("loading")} />;
  const error = (id ? notice.error : null) ?? vols.error ?? settings.error ?? states.error;
  if (error)
    return (
      <>
        <PageHeader title={t("composeTitle")} />
        <ErrorState error={error} onRetry={() => void (notice.refetch(), vols.refetch(), settings.refetch(), states.refetch())} />
      </>
    );
  if (notice.data && notice.data.status !== "draft")
    return (
      <>
        <PageHeader title={t("composeTitle")} />
        <Flashbar tone="info" title={t("notADraft")}>
          <Link to={ap(`notices/${notice.data.id}`)} className="font-medium text-link hover:underline">
            {t("openNotice")}
          </Link>
        </Flashbar>
      </>
    );
  const asked = fromAssistant?.draft?.fields;
  const askedVolcano = typeof asked?.volcano === "string" && vols.data?.some((v) => v.id === asked.volcano) ? asked.volcano : null;
  const volcano = askedVolcano ?? params.get("volcano") ?? notice.data?.volcano ?? vols.data?.[0]?.id ?? "";
  const base: NoticeFields = notice.data ?? prefill(vols.data?.find((v) => v.id === volcano), settings.data, states.data?.find((s) => s.volcano === volcano) ?? null);
  const filled = !notice.data && asked ? fromDraft({ ...asked, volcano }, base) : null;
  return (
    <Composer
      key={notice.data?.id ?? `${volcano}-${filled ? fromAssistant?.id : ""}`}
      draft={notice.data ?? null}
      initial={filled?.fields ?? base}
      initialObs={filled?.observation_ids ?? notice.data?.observation_ids ?? []}
      notice={fromAssistant ? <AssistantDraftNotice state={fromAssistant} /> : null}
      prefilled={!!filled}
    />
  );
}

function Composer({ draft, initial, initialObs, notice, prefilled }: { draft: Notice | null; initial: NoticeFields; initialObs: string[]; notice: ReactNode; prefilled: boolean }) {
  const t = useAT();
  const name = useCodeName();
  const nav = useNavigate();
  const notify = useNotify();
  const perms = usePerms();
  const now = useNow(30_000);
  const [f, setF] = useState<NoticeFields>(initial);
  const [obsIds, setObsIds] = useState<string[]>(initialObs);
  const [dirty, setDirty] = useState(prefilled);
  const [confirm, setConfirm] = useState<"issue" | "delete" | null>(null);
  const formRef = useRef<HTMLDivElement>(null);

  const vols = useRegistryVolcanoes();
  const settings = useSettings();
  const states = useVolcanoStates();
  const recipients = useRecipients();
  const notices = useNotices({ volcano: f.volcano });
  const level = useAlertLevel(f.volcano || null);
  const assessment = useLatestAssessment(f.volcano || null);
  const event = useLatestEvent(f.volcano || null, settings.data?.eruption_types ?? []);
  const obs = useObservations({ volcano: f.volcano, from: new Date(now - 2 * DAY).toISOString() });
  const save = useSaveNotice();
  const action = useNoticeAction();
  const del = useDeleteNotice();

  const s = settings.data!;
  const state = states.data?.find((x) => x.volcano === f.volcano) ?? null;
  const previous = state?.colour_code ?? "unassigned";
  const year = new Date(now).getUTCFullYear();
  const carry = s.numbering.carry_over.find((c) => c.volcano === f.volcano && c.year === year)?.last_number ?? 0;
  const number = issueNumber(notices.data ?? [], { id: draft?.id ?? "", volcano: f.volcano, status_indicator: f.status_indicator }, year, carry);
  const active = (recipients.data ?? []).filter((r) => r.active);
  const aftn = s.aftn.enabled && active.some((r) => r.channel === "aftn");
  const problems = useMemo(() => validate(f, now, { aftn }), [f, now, aftn]);
  const text = render(f, { dtg: dtg(new Date(now).toISOString()), number, previous_code: previous });
  const subj = subject(f, number);
  const twoPerson = s.two_person_rule;
  const canIssue = twoPerson ? perms.can("aviation.notices.create") : perms.can("aviation.notices.send");

  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const set = (patch: Partial<NoticeFields>) => {
    setDirty(true);
    setF((cur) => {
      const next = { ...cur, ...patch };
      return "activity" in patch && patch.activity !== cur.activity ? settleActivity(next) : next;
    });
  };
  const problemText = (p: Problem) => t(`problem_${p.code}`, { field: t(`field_${p.field}`) });
  const problem = (field: Problem["field"]) => {
    const p = problems.find((x) => x.field === field);
    return p ? problemText(p) : null;
  };
  const jump = (field: string) => {
    const box = formRef.current?.querySelector<HTMLElement>(`[data-section="${sectionOf(field)}"]`);
    const el = box?.querySelector<HTMLElement>('[aria-invalid="true"]') ?? box?.querySelector<HTMLElement>("input, select, textarea");
    box?.scrollIntoView({ block: "start", behavior: "smooth" });
    el?.focus({ preventScroll: true });
  };

  const onVolcano = (id: string) => {
    const v = vols.data?.find((x) => x.id === id);
    if (!v) return;
    setObsIds([]);
    set({ ...fromRegistry(f, v) });
  };
  const resetRegistry = () => {
    const v = vols.data?.find((x) => x.id === f.volcano);
    if (v) set(fromRegistry(f, v));
  };
  const useObservation = (o: Observation) => {
    setDirty(true);
    setF((cur) => fromObservation(cur, o, s.cloud_unit));
    setObsIds((ids) => (ids.includes(o.id) ? ids : [...ids, o.id]));
  };

  const persist = async (): Promise<Notice> => {
    const n = await save.mutateAsync({ id: draft?.id ?? null, body: { ...f, observation_ids: obsIds } });
    setDirty(false);
    return n;
  };
  const onSave = async () => {
    try {
      const n = await persist();
      notify({ type: "success", header: t("draftSaved") });
      if (!draft) nav(ap(`compose/${n.id}`), { replace: true });
    } catch (e) {
      notify({ type: "error", header: t("saveFailed"), content: e instanceof Error ? e.message : undefined });
    }
  };
  const onIssue = async () => {
    try {
      const n = await persist();
      const out = await action.mutateAsync({ id: n.id, action: twoPerson ? "submit" : "send" });
      setConfirm(null);
      notify({ type: "success", header: twoPerson ? t("submitted", { number: out.number ?? "" }) : t("sent", { number: out.number ?? "" }) });
      nav(ap(`notices/${out.id}`));
    } catch (e) {
      notify({ type: "error", header: twoPerson ? t("submitFailed") : t("sendFailed"), content: e instanceof Error ? e.message : undefined });
    }
  };
  const onDelete = async () => {
    if (!draft) return;
    try {
      await del.mutateAsync(draft.id);
      setConfirm(null);
      notify({ type: "success", header: t("draftDeleted") });
      nav(ap("notices"));
    } catch (e) {
      notify({ type: "error", header: t("deleteFailed"), content: e instanceof Error ? e.message : undefined });
    }
  };

  const busy = save.isPending || action.isPending;
  const hint = event.data ? { type: event.data.type, time: event.data.time } : null;
  const blockReason = blocking(problems) ? t("fixErrorsFirst") : active.length === 0 ? t("noRecipientsReason") : undefined;

  return (
    <>
      <PageHeader
        title={draft ? t("editDraftTitle") : t("composeTitle")}
        description={t("composeDescription")}
        breadcrumbs={
          <Link to={ap("notices")} className="text-link hover:underline">
            {t("navNotices")}
          </Link>
        }
      />
      {notice && <div className="mb-4">{notice}</div>}
      {draft?.return_comment && (
        <div className="mb-4">
          <Flashbar tone="warn" title={t("returnedTitle")}>
            {draft.return_comment}
          </Flashbar>
        </div>
      )}
      {draft?.corrects && (
        <div className="mb-4">
          <Flashbar tone="info" title={t("correctionTitle")}>
            <Link to={ap(`notices/${draft.corrects}`)} className="font-medium text-link hover:underline">
              {t("openCorrected")}
            </Link>
          </Flashbar>
        </div>
      )}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,30rem)]">
        <div ref={formRef} className="flex min-w-0 flex-col gap-4">
          <div data-section="volcano">
            <VolcanoSection f={f} set={set} problem={problem} volcanoes={vols.data ?? []} onVolcano={onVolcano} onReset={resetRegistry} />
          </div>
          <div data-section="code">
            <CodeSection f={f} set={set} problem={problem} previous={previous} publicLevel={level.data?.current ? t(`level_${level.data.current.level}`) : null} />
          </div>
          <div data-section="activity">
            <ActivitySection f={f} set={set} problem={problem} eruptionHint={hint} onUseEvent={() => hint && set({ onset_kind: "time", onset_at: hint.time, ...(f.activity === "nil" || f.activity === "heightened_unrest" ? { activity: "eruption_occurred" } : {}) })} />
          </div>
          <div data-section="cloud">
            <CloudSection f={f} set={set} problem={problem} observations={obs.data ?? []} attached={obsIds} onUseObservation={useObservation} />
          </div>
          <div data-section="message">
            <MessageSection
              f={f}
              set={set}
              problem={problem}
              assessmentHint={assessment.data?.summary_en || null}
              onUseAssessment={() => assessment.data && set({ remarks: assessment.data.summary_en.toUpperCase().replace(/\s+/g, " ").slice(0, 256) })}
            />
          </div>
          <EvidenceList observations={obs.data ?? []} ids={obsIds} onRemove={(id) => (setDirty(true), setObsIds((x) => x.filter((y) => y !== id)))} />
        </div>
        <div className="flex min-w-0 flex-col gap-4 xl:sticky xl:top-4 xl:self-start">
          <section aria-labelledby="vona-drawing-title" className="min-w-0 rounded-xl border border-line bg-surface p-4 shadow-card">
            <h2 id="vona-drawing-title" className="type-subheading mb-2 text-fg">
              {t("plumeLiveTitle")}
            </h2>
            <PlumeProfile
              summitM={f.source_elev_m}
              code={f.current_code}
              showFL
              height={260}
              caption={t("plumeLiveCaption")}
              column={{
                kind: f.cloud_kind === "height" && f.cloud_height_m === null ? "unknown" : f.cloud_kind,
                topM: f.cloud_height_m === null ? null : f.cloud_ref === "abv_source" ? f.cloud_height_m + (f.source_elev_m ?? 0) : f.cloud_height_m,
                above: f.cloud_above,
                movement: f.movement,
              }}
            />
          </section>
          <Preview text={text} subject={subj} problems={problems} aftn={aftn} problemText={problemText} onJump={jump} />
          <div className="flex flex-wrap items-center gap-2 rounded-xl border border-line bg-surface p-4 shadow-card">
            <p className="w-full text-xs text-fg-muted">{twoPerson ? t("twoPersonOn", { count: active.length }) : t("twoPersonOff", { count: active.length })}</p>
            <Button variant="primary" onClick={() => setConfirm("issue")} disabled={busy || !canIssue || !!blockReason} disabledReason={!canIssue ? t("noIssuePermission") : blockReason}>
              {twoPerson ? <ShieldCheck aria-hidden className="size-4" /> : <Send aria-hidden className="size-4" />}
              {twoPerson ? t("submitForApproval") : t("sendNow")}
            </Button>
            <Button onClick={onSave} loading={save.isPending} disabled={busy || !f.volcano}>
              <Save aria-hidden className="size-4" />
              {t("saveDraft")}
            </Button>
            {draft && (
              <Button variant="ghost" onClick={() => setConfirm("delete")} disabled={busy}>
                <Trash2 aria-hidden className="size-4" />
                {t("deleteDraft")}
              </Button>
            )}
          </div>
        </div>
      </div>
      <ConfirmDialog
        open={confirm === "issue"}
        tone="primary"
        title={twoPerson ? t("confirmSubmitTitle") : t("confirmSendTitle")}
        description={twoPerson ? t("confirmSubmitBody", { number }) : t("confirmSendBody", { count: active.length, number })}
        confirmLabel={twoPerson ? t("submitForApproval") : t("sendNow")}
        busy={busy}
        onCancel={() => setConfirm(null)}
        onConfirm={onIssue}
      >
        <p className="text-sm text-fg">{previous !== f.current_code ? t("codeChange", { from: name(previous), to: name(f.current_code) }) : t("codeSame", { code: name(f.current_code) })}</p>
        {f.status_indicator && <p className="mt-1 text-sm font-medium text-warn">{t("indicatorWarning", { indicator: f.status_indicator })}</p>}
      </ConfirmDialog>
      <ConfirmDialog open={confirm === "delete"} title={t("confirmDeleteTitle")} description={t("confirmDeleteBody")} confirmLabel={t("deleteDraft")} busy={del.isPending} onCancel={() => setConfirm(null)} onConfirm={onDelete} />
    </>
  );
}
