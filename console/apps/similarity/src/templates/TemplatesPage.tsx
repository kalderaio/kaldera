import { useState } from "react";
import { Link } from "react-router";
import { Play, Trash2 } from "lucide-react";
import { useNotify } from "@openkaldera/app-sdk";
import { Badge, Button, Checkbox, ConfirmDialog, Dialog, ErrorState, Field, Input, Loading, Toggle } from "@openkaldera/ui";
import { useCancelRun, useCreateRun, useDeleteTemplate, usePatchTemplate, useRuns, useTemplates } from "../api/client";
import type { Run, Template } from "../api/schemas";
import { num, Panel, short, SimPage, TEMPLATES, useSimPermissions, useST, useVolcano } from "../shared/frame";

const STATUS_TONE = { queued: "info", running: "info", done: "ok", failed: "bad", cancelled: "neutral" } as const;

export function TemplatesPage() {
  const t = useST();
  const { volcano } = useVolcano();
  const tpls = useTemplates(volcano?.id ?? null);
  const runs = useRuns(volcano?.id ?? null);
  const perms = useSimPermissions();
  const can = perms.can(TEMPLATES);
  const [starting, setStarting] = useState(false);
  const body = (() => {
    if (tpls.error || runs.error) return <ErrorState error={tpls.error ?? runs.error} onRetry={() => { void tpls.refetch(); void runs.refetch(); }} />;
    if (!tpls.data || !runs.data || !volcano) return <Loading label={t("loading")} />;
    const sig = volcano.settings.signature;
    return (
      <div className="grid items-start gap-[var(--d-gap)] xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <Panel id="sm-templates" title={t("templatesTitle", { n: tpls.data.length })}>
          {tpls.data.length === 0 ? <p className="text-sm text-fg-muted">{t("noTemplates")}</p> : <TemplateList list={tpls.data} signature={sig} can={can} reason={perms.reason(TEMPLATES)} volcano={volcano.id} />}
        </Panel>
        <Panel
          id="sm-runs"
          title={t("runsTitle")}
          actions={
            <Button size="sm" variant="primary" onClick={() => setStarting(true)} disabled={!can || !tpls.data.some((x) => x.signature === sig)} disabledReason={!can ? perms.reason(TEMPLATES) : t("needTemplate")}>
              <Play aria-hidden className="size-4" />
              {t("newRun")}
            </Button>
          }
        >
          {runs.data.length === 0 ? <p className="text-sm text-fg-muted">{t("noRuns")}</p> : <RunList runs={runs.data} templates={tpls.data} can={can} volcano={volcano.id} />}
        </Panel>
        {starting && <NewRun templates={tpls.data.filter((x) => x.signature === sig)} onClose={() => setStarting(false)} />}
      </div>
    );
  })();
  return (
    <SimPage title={t("matchingTitle")} description={t("matchingDescription")}>
      {body}
    </SimPage>
  );
}

function TemplateList({ list, signature, can, reason, volcano }: { list: Template[]; signature: string; can: boolean; reason?: string; volcano: string }) {
  const t = useST();
  const notify = useNotify();
  const patch = usePatchTemplate();
  const rm = useDeleteTemplate();
  const [del, setDel] = useState<Template | null>(null);
  return (
    <>
      <ul className="flex flex-col divide-y divide-line/60">
        {list.map((x) => {
          const stale = x.signature !== signature;
          return (
            <li key={x.id} className="flex flex-wrap items-center gap-x-[var(--d-gap-s)] gap-y-1 py-1.5">
              <Toggle
                checked={x.active}
                disabled={!can || (stale && !x.active)}
                description={!can ? reason : stale ? t("staleTemplate") : undefined}
                onChange={(v) => patch.mutate({ id: x.id, active: v }, { onError: (e) => notify({ type: "error", header: t("templateFailed"), content: e.message }) })}
              >
                <span className="font-medium">{x.label}</span>
              </Toggle>
              <span className="text-xs text-fg-muted">
                {x.source === "family" && x.family_id ? (
                  <Link to={`/similarity/families/${encodeURIComponent(x.family_id)}?volcano=${encodeURIComponent(volcano)}`} className="text-link hover:underline">
                    {t("fromFamily")}
                  </Link>
                ) : (
                  t("fromEvent", { id: x.event_id ?? "—" })
                )}
                {` · ${t("templateShape", { n: x.channels.length, s: num(x.duration_s, 1) })}`}
              </span>
              {stale && <Badge tone="warn">{t("staleShort")}</Badge>}
              <Button size="sm" variant="ghost" className="ms-auto" aria-label={t("deleteTemplate", { name: x.label })} disabled={!can} disabledReason={can ? undefined : reason} onClick={() => setDel(x)}>
                <Trash2 aria-hidden className="size-4" />
              </Button>
            </li>
          );
        })}
      </ul>
      <p className="mt-2 text-xs text-fg-muted">{t("activeKey")}</p>
      <ConfirmDialog
        open={!!del}
        title={t("deleteTemplateTitle")}
        description={t("deleteTemplateBody", { name: del?.label ?? "" })}
        confirmLabel={t("delete")}
        busy={rm.isPending}
        error={rm.error}
        onConfirm={() => del && rm.mutate(del.id, { onSuccess: () => setDel(null) })}
        onCancel={() => setDel(null)}
      />
    </>
  );
}

function RunList({ runs, templates, can, volcano }: { runs: Run[]; templates: Template[]; can: boolean; volcano: string }) {
  const t = useST();
  const cancel = useCancelRun();
  const name = (id: string) => templates.find((x) => x.id === id)?.label ?? id;
  return (
    <ul className="flex flex-col divide-y divide-line/60">
      {runs.map((r) => (
        <li key={r.id} className="flex flex-wrap items-center gap-x-[var(--d-gap-s)] gap-y-1 py-1.5">
          <Link to={`/similarity/runs/${encodeURIComponent(r.id)}?volcano=${encodeURIComponent(volcano)}`} className="text-sm font-medium text-link hover:underline">
            {r.mode === "continuous" ? t("continuousRun") : `${short(r.start)} – ${short(r.end)}`}
          </Link>
          <Badge tone={STATUS_TONE[r.status]}>{t(`status_${r.status}`)}</Badge>
          <span className="text-xs text-fg-muted">
            {r.templates.map(name).join(", ")} · {t("runFound", { n: Number(r.stats.detections ?? 0) })}
            {r.post ? "" : ` · ${t("notPosted")}`}
          </span>
          {(r.status === "running" || r.status === "queued") && r.mode === "batch" && (
            <>
              <progress className="h-1.5 w-24" max={1} value={r.progress} aria-label={t("progress")} />
              <Button size="sm" className="ms-auto" disabled={!can} loading={cancel.isPending} onClick={() => cancel.mutate(r.id)}>
                {t("cancelRun")}
              </Button>
            </>
          )}
          {r.error && <span className="w-full text-xs text-bad">{r.error}</span>}
        </li>
      ))}
    </ul>
  );
}

const iso = (local: string) => (local ? new Date(`${local}:00Z`).toISOString() : "");
const local = (d: Date) => d.toISOString().slice(0, 16);

function NewRun({ templates, onClose }: { templates: Template[]; onClose: () => void }) {
  const t = useST();
  const notify = useNotify();
  const create = useCreateRun();
  const now = new Date();
  const [picked, setPicked] = useState<string[]>(templates.filter((x) => x.active).map((x) => x.id).slice(0, 20));
  const [start, setStart] = useState(local(new Date(now.getTime() - 7 * 86_400_000)));
  const [end, setEnd] = useState(local(new Date(now.getTime() - 60_000)));
  const [post, setPost] = useState(true);
  const days = (Date.parse(iso(end)) - Date.parse(iso(start))) / 86_400_000;
  const bad = picked.length === 0 ? t("pickTemplate") : !(days > 0) ? t("endAfterStart") : days > 31 ? t("tooLong") : null;
  return (
    <Dialog
      open
      title={t("newRun")}
      description={t("newRunDescription")}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>{t("cancel")}</Button>
          <Button
            variant="primary"
            disabled={!!bad}
            disabledReason={bad ?? undefined}
            loading={create.isPending}
            onClick={() =>
              create.mutate(
                { templates: picked, start: iso(start), end: iso(end), post },
                { onSuccess: () => { notify({ type: "success", header: t("runQueued") }); onClose(); }, onError: (e) => notify({ type: "error", header: t("runFailed"), content: e.message }) },
              )
            }
          >
            {t("startRun")}
          </Button>
        </>
      }
    >
      <div className="grid gap-[var(--d-gap-s)]">
        <fieldset>
          <legend className="mb-1 text-sm font-medium text-fg">{t("runTemplates")}</legend>
          <div className="flex flex-col gap-1">
            {templates.map((x) => (
              <Checkbox key={x.id} checked={picked.includes(x.id)} onChange={(v) => setPicked((p) => (v ? [...p, x.id] : p.filter((i) => i !== x.id)))}>
                {x.label}
              </Checkbox>
            ))}
          </div>
        </fieldset>
        <div className="grid grid-cols-2 gap-[var(--d-gap-s)]">
          <Field label={t("runStart")}>
            <Input type="datetime-local" value={start} onChange={(e) => setStart(e.target.value)} />
          </Field>
          <Field label={t("runEnd")}>
            <Input type="datetime-local" value={end} onChange={(e) => setEnd(e.target.value)} />
          </Field>
        </div>
        <Toggle checked={post} onChange={setPost}>
          {t("runPost")}
        </Toggle>
        <p className="text-xs text-fg-muted">{post ? t("runPostOn") : t("runPostOff")}</p>
      </div>
    </Dialog>
  );
}
