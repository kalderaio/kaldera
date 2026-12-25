import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { clsx } from "clsx";
import { Save } from "lucide-react";
import { useNotify } from "@openkaldera/app-sdk";
import { Button, EmptyState, ErrorState, Field, Input, Loading, PageHeader } from "@openkaldera/ui";
import { AssistantDraftNotice, useAssistantDraft, useDebounced, type AssistantDraftState } from "@openkaldera/sdk";
import { useAudiencePreview, useBroadcast, useBroadcasts, useSaveBroadcast, useSettings, useTemplates } from "../api/hooks";
import { PRIORITIES, type Broadcast, type BroadcastInput, type Priority } from "../api/schemas";
import { needsCap } from "../model/checks";
import { Stepper } from "../shared/Stepper";
import { PriorityBadge } from "../shared/ui";
import { useBT } from "../text";
import { AudienceStep } from "./AudienceStep";
import { ChannelsStep } from "./ChannelsStep";
import { fromAssistantDraft } from "./assistantDraft";
import { applyTemplate, blankDraft, emptyCap, fromBroadcast, toInput } from "./draft";
import { MessageStep } from "./MessageStep";
import { ReviewStep } from "./ReviewStep";
import { SummaryStrip } from "./SummaryStrip";

export type Step = "audience" | "channels" | "message" | "review";
const STEPS: Step[] = ["audience", "channels", "message", "review"];

export function ComposePage() {
  const { id } = useParams();
  const t = useBT();
  const existing = useBroadcast(id ?? "");
  const settings = useSettings();
  const assistant = useAssistantDraft("broadcast");
  if ((id && existing.isPending) || (!id && assistant.loading)) return <Loading />;
  if (id && existing.isError)
    return (
      <>
        <PageHeader title={t("composeTitle")} />
        <ErrorState error={existing.error} onRetry={() => existing.refetch()} />
      </>
    );
  if (settings.isPending) return <Loading />;
  if (settings.isError) return <ErrorState error={settings.error} onRetry={() => settings.refetch()} />;
  const b = id ? existing.data : undefined;
  if (b && !["draft", "pending_approval", "approved"].includes(b.status))
    return (
      <>
        <PageHeader title={b.title} />
        <EmptyState
          title={t("composeLocked")}
          description={t("composeLockedBody")}
          headingLevel={2}
          action={
            <Link to={`/broadcast/broadcasts/${b.id}`} className="text-link hover:underline">
              {t("openBroadcast")}
            </Link>
          }
        />
      </>
    );
  return <Composer key={id ?? "new"} existing={b} tz={settings.data.default_timezone} assistant={assistant} />;
}

function Composer({ existing, tz, assistant }: { existing: Broadcast | undefined; tz: string; assistant: AssistantDraftState }) {
  const t = useBT();
  const notify = useNotify();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const templates = useTemplates();
  const broadcasts = useBroadcasts();
  const save = useSaveBroadcast();
  const [id, setId] = useState(existing?.id);
  const [d, setD] = useState<BroadcastInput>(() => (existing ? fromBroadcast(existing) : blankDraft(tz)));
  const [saved, setSaved] = useState(() => JSON.stringify(existing ? toInput(fromBroadcast(existing)) : null));
  const [step, setStep] = useState<Step>("audience");
  const [tried, setTried] = useState(false);
  const seeded = useRef(false);

  // A new broadcast can start from a template, a group, a contact, a copy of another broadcast or an assistant draft.
  useEffect(() => {
    if (existing || seeded.current) return;
    const tplId = params.get("template");
    const copy = params.get("copy");
    if ((tplId && !templates.data) || (copy && !broadcasts.data) || assistant.loading) return;
    seeded.current = true;
    let next = blankDraft(tz);
    const src = copy ? broadcasts.data?.find((b) => b.id === copy) : undefined;
    if (src) next = { ...fromBroadcast(src), title: t("copyOf", { name: src.title }), scheduled_at: null };
    const tpl = tplId ? templates.data?.find((x) => x.id === tplId) : undefined;
    if (tpl) next = applyTemplate(next, tpl);
    const g = params.get("group");
    const c = params.get("contact");
    if (g) next = { ...next, audience: { ...next.audience, groups: [g] } };
    if (c) next = { ...next, audience: { ...next.audience, contacts: [c] } };
    if (assistant.draft) next = fromAssistantDraft(assistant.draft.fields, next);
    setD(next);
  }, [templates.data, broadcasts.data, assistant.loading]); // eslint-disable-line react-hooks/exhaustive-deps

  const input = toInput(d);
  const dirty = JSON.stringify(input) !== saved;
  const previewInput = useDebounced(useMemo(() => ({ audience: d.audience, channels: d.channels, content: input.content, language_mode: d.language_mode }), [d.audience, d.channels, d.content, d.language_mode]), 250); // eslint-disable-line react-hooks/exhaustive-deps
  const preview = useAudiencePreview(previewInput);
  const template = templates.data?.find((x) => x.id === d.template_id) ?? null;

  /** Saves the draft and returns its id, for the actions that need it stored first. */
  const persist = async (quiet = false): Promise<string | null> => {
    setTried(true);
    if (!d.title.trim()) {
      notify({ type: "error", header: t("errTitle") });
      return null;
    }
    if (!dirty && id) return id;
    try {
      const b = await save.mutateAsync({ id, input });
      setId(b.id);
      setSaved(JSON.stringify(input));
      if (!quiet) notify({ type: "success", header: t("draftSaved") });
      if (!id) navigate(`/broadcast/compose/${b.id}`, { replace: true });
      return b.id;
    } catch (e) {
      notify({ type: "error", header: e instanceof Error ? e.message : String(e) });
      return null;
    }
  };

  const setPriority = (p: Priority) => setD({ ...d, priority: p, cap: needsCap(p) ? (d.cap ?? emptyCap()) : d.cap, request_ack: d.request_ack || needsCap(p) });
  const at = STEPS.indexOf(step);
  return (
    <>
      <PageHeader
        title={existing ? t("editBroadcast") : t("composeTitle")}
        description={t("composeDescription")}
        actions={
          <Button onClick={() => persist()} loading={save.isPending} disabled={!dirty && !!id}>
            <Save aria-hidden className="size-4" />
            {dirty || !id ? t("saveDraft") : t("draftSavedShort")}
          </Button>
        }
      />
      {!existing && assistant.id && (
        <div className="mb-4">
          <AssistantDraftNotice state={assistant} />
        </div>
      )}
      {existing?.status === "pending_approval" && <p className="mb-4 rounded-lg border border-warn/40 bg-warn-soft px-4 py-2 text-sm text-fg">{t("editPendingNote")}</p>}
      {existing?.status === "approved" && <p className="mb-4 rounded-lg border border-info/40 bg-info-soft px-4 py-2 text-sm text-fg">{t("editApprovedNote")}</p>}
      {existing?.review?.decision === "rejected" && existing.status === "draft" && (
        <p className="mb-4 rounded-lg border border-bad/40 bg-bad-soft px-4 py-2 text-sm text-fg">{t("returnedNote", { who: existing.review.by, comment: existing.review.comment })}</p>
      )}
      <section aria-label={t("basics")} className="mb-5 rounded-xl border border-line bg-surface shadow-card">
        <div className="grid grid-cols-1 gap-x-8 gap-y-4 px-5 py-4 xl:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
          <Field label={t("fTitle")} hint={t("fTitleHint")} error={tried && !d.title.trim() ? t("errTitle") : null}>
            <Input value={d.title} onChange={(e) => setD({ ...d, title: e.target.value })} />
          </Field>
          <fieldset aria-describedby="priority-about" className="min-w-0">
            <legend className="mb-1.5 text-xs font-medium text-fg">{t("fPriority")}</legend>
            <div className="grid grid-cols-[repeat(2,minmax(0,1fr))] gap-2 sm:flex sm:flex-wrap">
              {PRIORITIES.map((p) => (
                <label key={p} title={t(`prd_${p}`)} className={clsx("flex min-h-8 cursor-pointer items-center gap-2 rounded-lg border px-2.5 max-lg:min-h-11", d.priority === p ? "border-accent bg-accent-soft/50 ring-1 ring-accent" : "border-line hover:bg-surface-2")}>
                  <input type="radio" name="priority" className="size-4 shrink-0 accent-accent" checked={d.priority === p} onChange={() => setPriority(p)} />
                  <PriorityBadge priority={p} />
                </label>
              ))}
            </div>
            <p id="priority-about" aria-live="polite" className="mt-1.5 text-xs text-fg-muted">
              {t(`prd_${d.priority}`)}
            </p>
          </fieldset>
        </div>
        <SummaryStrip draft={d} preview={preview.data ?? null} loading={preview.isFetching} />
      </section>
      <Stepper steps={STEPS.map((s) => ({ id: s, label: t(`step_${s}`) }))} current={step} onSelect={(s) => setStep(s as Step)} />
      {preview.isError && <ErrorState error={preview.error} onRetry={() => preview.refetch()} />}
      {step === "audience" ? (
        <AudienceStep draft={d} onChange={setD} />
      ) : step === "channels" ? (
        <ChannelsStep draft={d} onChange={setD} />
      ) : step === "message" ? (
        <MessageStep draft={d} onChange={setD} />
      ) : (
        <ReviewStep draft={d} onChange={setD} preview={preview.data ?? null} template={template} persist={persist} existing={existing} dirty={dirty} />
      )}
      <div className="sticky bottom-0 z-10 mt-5 flex flex-wrap justify-between gap-3 rounded-t-xl border border-b-0 border-line bg-surface px-4 py-3 shadow-card">
        <Button variant="ghost" disabled={at === 0} onClick={() => setStep(STEPS[at - 1]!)}>
          {t("back")}
        </Button>
        {at < STEPS.length - 1 && (
          <Button variant="primary" onClick={() => setStep(STEPS[at + 1]!)}>
            {t("nextStep", { step: t(`step_${STEPS[at + 1]!}`) })}
          </Button>
        )}
      </div>
    </>
  );
}
