import { clsx } from "clsx";
import { useEffect, useId, useMemo, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { CheckCircle2, Copy, History, Megaphone, Plus, Send, Trash2, XCircle } from "lucide-react";
import { useNotify } from "@openkaldera/app-sdk";
import { Button, buttonClass, ConfirmDialog, Container, Dialog, EmptyState, ErrorState, Field, Flashbar, Input, Loading, PageHeader, Select, Tabs, tabId, Textarea } from "@openkaldera/ui";
import { useDeleteTemplate, useSaveTemplate, useTemplateAction, useTemplates } from "../api/hooks";
import { CHANNEL_KINDS, LANGUAGES, PRIORITIES, PURPOSES, type Language, type Purpose, type Priority, type Template, type VariantInput } from "../api/schemas";
import { broadcastVariables, emptyVariant, SAMPLE_VALUES } from "../model/template";
import { PreviewPanel } from "../previews/PreviewPanel";
import { usePerms } from "../shared/perms";
import { PriorityBadge } from "../shared/ui";
import { fmt, useBT } from "../text";
import { TemplateStatusBadge } from "./parts";
import { VariantEditor } from "./VariantEditor";

type Draft = { display_name: string; purpose: Purpose; priority: Priority; variants: VariantInput[] };

const strip = (v: VariantInput): VariantInput => ({ language: v.language, email_subject: v.email_subject, email_body: v.email_body, whatsapp_body: v.whatsapp_body, sms_body: v.sms_body, telegram_body: v.telegram_body });
const toDraft = (tpl: Template | undefined, copy?: Template): Draft =>
  tpl
    ? { display_name: tpl.display_name, purpose: tpl.purpose, priority: tpl.priority, variants: tpl.variants.map(strip) }
    : copy
      ? { display_name: copy.display_name, purpose: copy.purpose, priority: copy.priority, variants: copy.variants.map(strip) }
      : { display_name: "", purpose: "general", priority: "routine", variants: [strip(emptyVariant("id"))] };

export function TemplatePage() {
  const t = useBT();
  const { id } = useParams();
  const [params] = useSearchParams();
  const templates = useTemplates();
  if (templates.isPending) return <Loading />;
  if (templates.isError) return <ErrorState error={templates.error} onRetry={() => templates.refetch()} />;
  const tpl = id ? templates.data.find((x) => x.id === id) : undefined;
  if (id && !tpl)
    return (
      <>
        <PageHeader title={t("templateNotFound")} />
        <EmptyState title={t("templateNotFound")} description={t("templateNotFoundBody")} headingLevel={2} />
      </>
    );
  return <Editor key={tpl?.id ?? `new-${params.get("copy") ?? ""}`} tpl={tpl} />;
}


function Editor({ tpl }: { tpl: Template | undefined }) {
  const t = useBT();
  const perms = usePerms();
  const notify = useNotify();
  const navigate = useNavigate();
  const templates = useTemplates();
  const [params] = useSearchParams();
  const copyFrom = params.get("copy");
  const source = copyFrom ? templates.data?.find((x) => x.id === copyFrom) : undefined;
  const [d, setD] = useState<Draft>(() => {
    const base = toDraft(tpl, source);
    return source && !tpl ? { ...base, display_name: t("copyOf", { name: source.display_name }) } : base;
  });
  useEffect(() => {
    if (tpl) setD(toDraft(tpl));
  }, [tpl?.version]); // eslint-disable-line react-hooks/exhaustive-deps
  const [lang, setLang] = useState<Language>(d.variants[0]?.language ?? "id");
  const [note, setNote] = useState("");
  const [tried, setTried] = useState(false);
  const [deciding, setDeciding] = useState<null | "approve" | "reject">(null);
  const [deleting, setDeleting] = useState(false);
  const [values, setValues] = useState<Record<string, string>>(SAMPLE_VALUES);
  const save = useSaveTemplate();
  const action = useTemplateAction();
  const del = useDeleteTemplate();
  const panel = useId();
  const canEdit = perms.can("broadcast.templates.update") && tpl?.status !== "in_review";
  const dirty = !tpl || JSON.stringify(toDraft(tpl)) !== JSON.stringify(d);
  const variant = d.variants.find((v) => v.language === lang) ?? d.variants[0]!;
  const vars = useMemo(() => broadcastVariables(d.variants), [d.variants]);
  const nameError = tried && !d.display_name.trim() ? t("errName") : null;
  const emailError = d.variants.some((v) => !!v.email_subject.trim() !== !!v.email_body.trim());
  const emptyError = d.variants.some((v) => !v.email_body.trim() && !v.whatsapp_body.trim() && !v.sms_body.trim() && !v.telegram_body.trim());

  const doSave = () => {
    setTried(true);
    if (!d.display_name.trim() || emailError || emptyError) return;
    save.mutate(
      { id: tpl?.id, input: { ...d, note } },
      {
        onSuccess: (x) => {
          notify({ type: "success", header: t("templateSaved", { name: x.display_name, version: x.version }) });
          setNote("");
          if (!tpl) navigate(`/broadcast/templates/${x.id}`, { replace: true });
        },
      },
    );
  };
  const act = (a: "submit" | "approve" | "reject" | "whatsapp-submit", extra: { comment?: string; language?: string } = {}, done?: string) =>
    action.mutate(
      { id: tpl!.id, action: a, ...extra },
      {
        onSuccess: () => {
          if (done) notify({ type: "success", header: done });
          setDeciding(null);
        },
        onError: (e) => notify({ type: "error", header: e.message }),
      },
    );
  const addLanguage = (l: Language) => {
    setD({ ...d, variants: [...d.variants, strip(emptyVariant(l))] });
    setLang(l);
  };
  const missing = LANGUAGES.filter((l) => !d.variants.some((v) => v.language === l));

  return (
    <>
      <PageHeader
        title={tpl ? tpl.display_name : t("newTemplate")}
        description={tpl ? t("templateMeta", { version: tpl.version, when: fmt.dateTime(tpl.updated_at), who: tpl.updated_by || t("unknownPerson") }) : t("newTemplateDescription")}
        actions={
          tpl && (
            <>
              <TemplateStatusBadge status={tpl.status} />
              {perms.can("broadcast.messages.create") && (
                <Link to={`/broadcast/compose?template=${tpl.id}`} className={buttonClass("secondary")}>
                  <Megaphone aria-hidden className="size-4" />
                  {t("useTemplate")}
                </Link>
              )}
              {perms.can("broadcast.templates.update") && (
                <>
                  <Link to={`/broadcast/templates/new?copy=${tpl.id}`} className={buttonClass("ghost")}>
                    <Copy aria-hidden className="size-4" />
                    {t("duplicate")}
                  </Link>
                  <Button variant="danger" onClick={() => setDeleting(true)}>
                    <Trash2 aria-hidden className="size-4" />
                    {t("delete")}
                  </Button>
                </>
              )}
            </>
          )
        }
      />
      {tpl && <ReviewBanner tpl={tpl} dirty={dirty} onSubmit={() => act("submit", {}, t("sentForReview"))} onDecide={setDeciding} busy={action.isPending} />}
      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_24rem] 2xl:grid-cols-[minmax(0,1fr)_28rem]">
        <div className="flex min-w-0 flex-col gap-6">
          <Container title={t("templateAbout")}>
            <div className="grid gap-4 md:grid-cols-3">
              <div className="md:col-span-3">
                <Field label={t("fTemplateName")} error={nameError}>
                  <Input value={d.display_name} readOnly={!canEdit} onChange={(e) => setD({ ...d, display_name: e.target.value })} />
                </Field>
              </div>
              <Field label={t("purpose")}>
                <Select value={d.purpose} disabled={!canEdit} onChange={(e) => setD({ ...d, purpose: e.target.value as Purpose })} options={PURPOSES.map((p) => ({ value: p, label: t(`pu_${p}`) }))} />
              </Field>
              <Field label={t("defaultPriority")} hint={t(`prd_${d.priority}`)}>
                <Select value={d.priority} disabled={!canEdit} onChange={(e) => setD({ ...d, priority: e.target.value as Priority })} options={PRIORITIES.map((p) => ({ value: p, label: t(`pr_${p}`) }))} />
              </Field>
              <div className="flex items-end pb-1">
                <PriorityBadge priority={d.priority} size="md" />
              </div>
            </div>
          </Container>
          <Container
            title={t("templateMessages")}
            description={t("templateMessagesHint")}
            actions={
              canEdit && (
                <>
                  {missing.map((l) => (
                    <Button key={l} size="sm" variant="ghost" onClick={() => addLanguage(l)}>
                      <Plus aria-hidden className="size-4" />
                      {t("addLanguage", { language: t(`lang_${l}`) })}
                    </Button>
                  ))}
                  {d.variants.length > 1 && (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        const rest = d.variants.filter((v) => v.language !== lang);
                        setD({ ...d, variants: rest });
                        setLang(rest[0]!.language);
                      }}
                    >
                      <Trash2 aria-hidden className="size-4" />
                      {t("removeLanguage", { language: t(`lang_${lang}`) })}
                    </Button>
                  )}
                </>
              )
            }
          >
            <Tabs label={t("languages")} tabs={d.variants.map((v) => ({ id: v.language, label: t(`lang_${v.language}`) }))} value={variant.language} onChange={setLang} panelId={panel} />
            <div role="tabpanel" id={panel} aria-labelledby={tabId(panel, variant.language)} className="pt-4">
              <VariantEditor
                variant={variant}
                saved={tpl?.variants.find((v) => v.language === variant.language)}
                readOnly={!canEdit}
                onChange={(v) => setD({ ...d, variants: d.variants.map((x) => (x.language === v.language ? v : x)) })}
                onSubmitWhatsApp={perms.can("broadcast.templates.update") && tpl ? () => act("whatsapp-submit", { language: variant.language }, t("waSubmitted")) : undefined}
                submitting={action.isPending}
              />
            </div>
            {tried && (emailError || emptyError) && (
              <p role="alert" className="mt-3 text-sm text-bad">
                {emailError ? t("errEmailBoth") : t("errEmptyVariant")}
              </p>
            )}
          </Container>
          {canEdit && (
            <div className={clsx("z-10 -mx-1 flex flex-wrap items-end gap-3 rounded-xl border border-line bg-surface p-3 shadow-card", dirty && "sticky bottom-0")}>
              {tpl && (
                <div className="min-w-48 flex-1">
                  <Field label={t("changeNote")} hint={t("changeNoteHint")}>
                    <Input value={note} onChange={(e) => setNote(e.target.value)} />
                  </Field>
                </div>
              )}
              <div className="ms-auto flex gap-2">
                {tpl && dirty && (
                  <Button variant="ghost" onClick={() => setD(toDraft(tpl))}>
                    {t("discard")}
                  </Button>
                )}
                <Button variant="primary" disabled={!dirty} loading={save.isPending} onClick={doSave}>
                  {tpl ? t("saveVersion", { n: tpl.version + 1 }) : t("createTemplate")}
                </Button>
              </div>
              {save.error && (
                <div className="w-full">
                  <ErrorState error={save.error} />
                </div>
              )}
            </div>
          )}
          {tpl && <Versions tpl={tpl} />}
        </div>
        <div className="min-w-0 xl:sticky xl:top-4 xl:self-start">
          <Container title={t("previewTitle")}>
            <div className="flex flex-col gap-4">
              {vars.length > 0 && (
                <details className="rounded-lg border border-line p-3">
                  <summary className="cursor-pointer text-sm font-medium text-fg">{t("sampleValues", { count: vars.length })}</summary>
                  <div className="mt-3 grid gap-2">
                    {vars.map((v) => (
                      <Field key={v} label={`{{${v}}}`}>
                        <Input value={values[v] ?? ""} onChange={(e) => setValues({ ...values, [v]: e.target.value })} />
                      </Field>
                    ))}
                  </div>
                </details>
              )}
              <PreviewPanel variants={d.variants} channels={[...CHANNEL_KINDS]} values={values} />
            </div>
          </Container>
        </div>
      </div>
      <DecideDialog
        mode={deciding}
        busy={action.isPending}
        onClose={() => setDeciding(null)}
        onConfirm={(comment) => act(deciding!, { comment }, deciding === "approve" ? t("templateApproved") : t("templateRejected"))}
      />
      <ConfirmDialog
        open={deleting}
        title={t("deleteTemplateTitle", { name: tpl?.display_name ?? "" })}
        description={t("deleteTemplateBody")}
        confirmLabel={t("delete")}
        busy={del.isPending}
        error={del.error}
        onCancel={() => setDeleting(false)}
        onConfirm={() =>
          del.mutate(tpl!.id, {
            onSuccess: () => {
              notify({ type: "success", header: t("templateDeleted", { name: tpl!.display_name }) });
              navigate("/broadcast/templates");
            },
          })
        }
      />
    </>
  );
}

function ReviewBanner({ tpl, dirty, onSubmit, onDecide, busy }: { tpl: Template; dirty: boolean; onSubmit: () => void; onDecide: (m: "approve" | "reject") => void; busy: boolean }) {
  const t = useBT();
  const perms = usePerms();
  const tone = tpl.status === "approved" ? "ok" : tpl.status === "rejected" ? "bad" : tpl.status === "in_review" ? "warn" : "info";
  const title = t(`tsBanner_${tpl.status}`);
  const body =
    tpl.review && tpl.status !== "draft"
      ? t(tpl.review.decision === "approved" ? "reviewApprovedBy" : "reviewRejectedBy", { who: tpl.review.by, when: fmt.dateTime(tpl.review.at), comment: tpl.review.comment })
      : t(`tsBody_${tpl.status}`);
  return (
    <div className="mb-6 flex flex-col gap-2">
      <Flashbar tone={tone} title={title}>
        <span className="block">{body}</span>
        <span className="mt-2 flex flex-wrap gap-2">
          {(tpl.status === "draft" || tpl.status === "rejected") && perms.can("broadcast.templates.update") && (
            <Button size="sm" variant="primary" disabled={dirty} disabledReason={dirty ? t("saveFirst") : undefined} loading={busy} onClick={onSubmit}>
              <Send aria-hidden className="size-4" />
              {t("submitForReview")}
            </Button>
          )}
          {tpl.status === "in_review" && perms.can("broadcast.templates.approve") && (
            <>
              <Button size="sm" variant="primary" onClick={() => onDecide("approve")}>
                <CheckCircle2 aria-hidden className="size-4" />
                {t("approve")}
              </Button>
              <Button size="sm" variant="danger" onClick={() => onDecide("reject")}>
                <XCircle aria-hidden className="size-4" />
                {t("reject")}
              </Button>
            </>
          )}
        </span>
      </Flashbar>
    </div>
  );
}

export function DecideDialog({ mode, busy, onClose, onConfirm, subject }: { mode: null | "approve" | "reject"; busy: boolean; onClose: () => void; onConfirm: (comment: string) => void; subject?: string }) {
  const t = useBT();
  const [comment, setComment] = useState("");
  const need = mode === "reject" && !comment.trim();
  return (
    <Dialog
      open={mode !== null}
      onClose={onClose}
      size="sm"
      title={mode === "approve" ? t("approveTitle") : t("rejectTitle")}
      description={subject ?? (mode === "approve" ? t("approveBody") : t("rejectBody"))}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t("cancel")}
          </Button>
          <Button
            variant={mode === "approve" ? "primary" : "destructive"}
            loading={busy}
            disabled={need}
            disabledReason={need ? t("rejectNeedsComment") : undefined}
            onClick={() => {
              onConfirm(comment);
              setComment("");
            }}
          >
            {mode === "approve" ? t("approve") : t("reject")}
          </Button>
        </>
      }
    >
      <Field label={t("reviewComment")} hint={mode === "approve" ? t("optional") : undefined}>
        <Textarea rows={3} value={comment} onChange={(e) => setComment(e.target.value)} />
      </Field>
    </Dialog>
  );
}

function Versions({ tpl }: { tpl: Template }) {
  const t = useBT();
  return (
    <Container title={t("versionsTitle")}>
      <ol className="flex flex-col gap-3">
        {[...tpl.versions].reverse().map((v) => (
          <li key={v.version} className="flex items-start gap-3 text-sm">
            <History aria-hidden className="mt-0.5 size-4 shrink-0 text-fg-muted" />
            <div className="min-w-0">
              <span className="font-medium text-fg">{t("versionN", { n: v.version })}</span>
              <span className="text-fg-muted"> · {t("atBy", { when: fmt.dateTime(v.at), who: v.by })}</span>
              {v.note && <p className="text-fg-muted">{v.note}</p>}
            </div>
          </li>
        ))}
      </ol>
    </Container>
  );
}
