import { clsx } from "clsx";
import { useEffect, useState } from "react";
import { useSearchParams } from "react-router";
import { FilePlus2, FileText, History as HistoryIcon, Pencil, Pin, PinOff, Trash2 } from "lucide-react";
import { useNotify } from "@openkaldera/app-sdk";
import { ApiError } from "@openkaldera/sdk";
import { Markdown } from "@openkaldera/shell";
import { Button, ConfirmDialog, EmptyState, ErrorState, errorSummary, Flashbar, FormField, Input, Loading, Tabs, Textarea } from "@openkaldera/ui";
import { useCreateDoc, useDeleteDoc, useDoc, useDocs, usePatchDoc } from "../api/client";
import type { Plan, PlanDoc } from "../api/schemas";
import { Avatar } from "../shared/bits";
import { fmt, usePT } from "../shared/text";
import { usePeople, usePermissionsFor } from "../shared/usePlanner";

/**
 * A plan's pages, like a wiki beside the plan: briefings, method statements, field notes and reports, in Markdown.
 * Pinned pages come first. Saving names the version the edit started from, so two people never overwrite each
 * other unknowingly; every save keeps the earlier version.
 */
export function Docs({ plan }: { plan: Plan }) {
  const t = usePT();
  const perms = usePermissionsFor();
  const list = useDocs(plan.id);
  const [params, setParams] = useSearchParams();
  const open = params.get("doc") ?? "";
  const [creating, setCreating] = useState(false);
  const select = (id: string) => {
    const p = new URLSearchParams(params);
    if (id) p.set("doc", id);
    else p.delete("doc");
    setParams(p, { replace: true });
  };
  const canWrite = perms.can("planner.docs.update");
  if (list.isPending) return <Loading />;
  if (list.isError) return <ErrorState error={list.error} onRetry={() => list.refetch()} />;
  const docs = list.data;
  const current = open || docs[0]?.id || "";
  return (
    <div className="grid gap-5 lg:grid-cols-[16rem_minmax(0,1fr)]">
      <nav aria-label={t("docsNav")} className="flex flex-col gap-2">
        {canWrite && (
          <Button variant="primary" onClick={() => setCreating(true)} className="justify-center">
            <FilePlus2 aria-hidden className="size-4" />
            {t("newDoc")}
          </Button>
        )}
        {docs.length > 0 && (
          <ul className="flex flex-col gap-0.5">
            {docs.map((d) => (
              <li key={d.id}>
                <button
                  type="button"
                  aria-current={d.id === current ? "page" : undefined}
                  onClick={() => select(d.id)}
                  className={clsx("flex w-full items-start gap-2 rounded-lg px-2.5 py-2 text-start text-sm", d.id === current ? "bg-accent-soft font-medium text-fg" : "text-fg-muted hover:bg-surface-2 hover:text-fg")}
                >
                  {d.pinned ? <Pin aria-hidden className="mt-0.5 size-3.5 shrink-0 text-accent" /> : <FileText aria-hidden className="mt-0.5 size-3.5 shrink-0" />}
                  <span className="min-w-0">
                    <span className="block truncate">{d.title}</span>
                    <span className="block text-xs font-normal text-fg-subtle">{fmt.ago(d.updated_at)}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </nav>
      <div className="min-w-0">
        {creating ? (
          <Editor plan={plan} onDone={(id) => (setCreating(false), id && select(id))} />
        ) : current ? (
          <Page key={current} plan={plan} id={current} canWrite={canWrite} onDeleted={() => select("")} />
        ) : (
          <EmptyState headingLevel={2} icon={FileText} title={t("docsEmptyTitle")} description={t("docsEmptyBody")} />
        )}
      </div>
    </div>
  );
}

function Page({ plan, id, canWrite, onDeleted }: { plan: Plan; id: string; canWrite: boolean; onDeleted: () => void }) {
  const t = usePT();
  const perms = usePermissionsFor();
  const people = usePeople();
  const notify = useNotify();
  const q = useDoc(plan.id, id);
  const patch = usePatchDoc();
  const del = useDeleteDoc();
  const [editing, setEditing] = useState(false);
  const [history, setHistory] = useState(false);
  const [deleting, setDeleting] = useState(false);
  if (q.isPending) return <Loading />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  const d = q.data;
  if (editing) return <Editor plan={plan} doc={d} onDone={() => setEditing(false)} />;
  return (
    <article aria-labelledby={`doc-${d.id}`} className="rounded-xl border border-line bg-surface shadow-card">
      <header className="flex flex-wrap items-start gap-3 border-b border-line px-5 py-4">
        <div className="min-w-0 flex-1">
          <h2 id={`doc-${d.id}`} className="text-lg font-semibold text-fg">{d.title}</h2>
          <p className="mt-0.5 text-xs text-fg-muted">
            {t("docMeta", { version: d.version, who: people.nameOf(d.updated_by), when: fmt.ago(d.updated_at) })}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {canWrite && (
            <>
              <Button size="sm" onClick={() => setEditing(true)}>
                <Pencil aria-hidden className="size-4" />
                {t("edit")}
              </Button>
              <Button size="sm" variant="ghost" aria-pressed={d.pinned} loading={patch.isPending} onClick={() => patch.mutate({ plan: plan.id, id: d.id, pinned: !d.pinned })}>
                {d.pinned ? <PinOff aria-hidden className="size-4" /> : <Pin aria-hidden className="size-4" />}
                {d.pinned ? t("docUnpin") : t("docPin")}
              </Button>
            </>
          )}
          {d.revisions.length > 0 && (
            <Button size="sm" variant="ghost" aria-expanded={history} onClick={() => setHistory((h) => !h)}>
              <HistoryIcon aria-hidden className="size-4" />
              {t("docHistory", { count: d.revisions.length })}
            </Button>
          )}
          {perms.can("planner.plans.update") && (
            <Button size="sm" variant="danger" onClick={() => setDeleting(true)}>
              <Trash2 aria-hidden className="size-4" />
              {t("delete")}
            </Button>
          )}
        </div>
      </header>
      <div className="max-w-3xl px-5 py-4">{d.body.trim() ? <Markdown source={d.body} base={3} /> : <p className="text-sm text-fg-subtle">{t("docEmpty")}</p>}</div>
      {history && <Revisions doc={d} plan={plan} canWrite={canWrite} />}
      <ConfirmDialog
        open={deleting}
        title={t("docDeleteTitle", { title: d.title })}
        description={t("docDeleteBody")}
        confirmLabel={t("delete")}
        busy={del.isPending}
        error={del.error}
        onCancel={() => setDeleting(false)}
        onConfirm={() =>
          del.mutate(
            { plan: plan.id, id: d.id },
            {
              onSuccess: () => {
                notify({ type: "success", header: t("docDeleted", { title: d.title }) });
                setDeleting(false);
                onDeleted();
              },
            },
          )
        }
      />
    </article>
  );
}

function Revisions({ doc, plan, canWrite }: { doc: PlanDoc; plan: Plan; canWrite: boolean }) {
  const t = usePT();
  const notify = useNotify();
  const patch = usePatchDoc();
  const [shown, setShown] = useState(doc.revisions[0]?.version ?? 0);
  const r = doc.revisions.find((x) => x.version === shown);
  return (
    <section aria-label={t("docHistoryTitle")} className="grid gap-4 border-t border-line px-5 py-4 md:grid-cols-[14rem_minmax(0,1fr)]">
      <ol className="flex flex-col gap-0.5">
        {doc.revisions.map((x) => (
          <li key={x.version}>
            <button
              type="button"
              aria-pressed={x.version === shown}
              onClick={() => setShown(x.version)}
              className={clsx("flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-start text-sm", x.version === shown ? "bg-surface-2 font-medium text-fg" : "text-fg-muted hover:bg-surface-2")}
            >
              <Avatar email={x.by} size="xs" />
              <span>
                {t("docVersion", { version: x.version })}
                <span className="block text-xs font-normal text-fg-subtle">{fmt.dateTime(x.at)}</span>
              </span>
            </button>
          </li>
        ))}
      </ol>
      {r && (
        <div className="min-w-0 rounded-lg border border-dashed border-line p-4">
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <h3 className="flex-1 text-sm font-semibold text-fg">{r.title}</h3>
            {canWrite && (
              <Button
                size="sm"
                loading={patch.isPending}
                onClick={() =>
                  patch.mutate(
                    { plan: plan.id, id: doc.id, title: r.title, body: r.body, version: doc.version },
                    { onSuccess: () => notify({ type: "success", header: t("docRestored", { version: r.version }) }), onError: (e) => notify({ type: "error", header: t("docNotSaved"), content: errorSummary(e) }) },
                  )
                }
              >
                {t("docRestore")}
              </Button>
            )}
          </div>
          <Markdown source={r.body || " "} base={4} />
        </div>
      )}
    </section>
  );
}

/** Writes a new page or a new version of one, with a preview of the Markdown as it will read. */
function Editor({ plan, doc, onDone }: { plan: Plan; doc?: PlanDoc; onDone: (id?: string) => void }) {
  const t = usePT();
  const notify = useNotify();
  const people = usePeople();
  const create = useCreateDoc();
  const patch = usePatchDoc();
  const latest = useDoc(plan.id, doc?.id ?? "");
  const [title, setTitle] = useState(doc?.title ?? "");
  const [body, setBody] = useState(doc?.body ?? "");
  const [base, setBase] = useState(doc?.version ?? 1);
  const [mode, setMode] = useState<"write" | "preview">("write");
  const [conflict, setConflict] = useState(false);
  const [tried, setTried] = useState(false);
  const m = doc ? patch : create;
  useEffect(() => {
    if (!doc) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "s") {
        e.preventDefault();
        document.getElementById("doc-save")?.click();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [doc]);
  const save = () => {
    setTried(true);
    if (!title.trim()) return;
    if (!doc)
      create.mutate(
        { plan: plan.id, title: title.trim(), body },
        {
          onSuccess: (d) => {
            notify({ type: "success", header: t("docCreated", { title: d.title }) });
            onDone(d.id);
          },
        },
      );
    else
      patch.mutate(
        { plan: plan.id, id: doc.id, title: title.trim(), body, version: base },
        {
          onSuccess: () => {
            notify({ type: "success", header: t("docSaved") });
            onDone();
          },
          onError: (e) => {
            if (e instanceof ApiError && e.status === 409) {
              setConflict(true);
              void latest.refetch();
            }
          },
        },
      );
  };
  return (
    <section aria-label={doc ? t("docEditTitle", { title: doc.title }) : t("newDoc")} className="flex flex-col gap-4 rounded-xl border border-line bg-surface p-5 shadow-card">
      {conflict && latest.data && (
        <Flashbar tone="warn" title={t("docConflictTitle", { who: people.nameOf(latest.data.updated_by), version: latest.data.version })}>
          <span className="block">{t("docConflictBody")}</span>
          <span className="mt-2 flex flex-wrap gap-2">
            <Button size="sm" onClick={() => (setBody(latest.data!.body), setTitle(latest.data!.title), setBase(latest.data!.version), setConflict(false))}>{t("docTakeTheirs")}</Button>
            <Button size="sm" onClick={() => (setBase(latest.data!.version), setConflict(false))}>{t("docKeepMine")}</Button>
          </span>
        </Flashbar>
      )}
      <FormField label={t("docTitle")} errorText={tried && !title.trim() ? t("errTitle") : null} stretch>
        <Input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} />
      </FormField>
      <div className="flex flex-col gap-2">
        <Tabs label={t("docBody")} panelId="doc-editor" value={mode} onChange={setMode} tabs={[{ id: "write", label: t("docWrite") }, { id: "preview", label: t("docPreview") }]} />
        <div id="doc-editor" role="tabpanel" aria-labelledby={`doc-editor-tab-${mode}`}>
          {mode === "write" ? (
            <Textarea aria-label={t("docBody")} value={body} onChange={(e) => setBody(e.target.value)} rows={18} className="font-mono text-sm" />
          ) : (
            <div className="min-h-64 rounded-lg border border-line p-4">{body.trim() ? <Markdown source={body} base={3} /> : <p className="text-sm text-fg-subtle">{t("docEmpty")}</p>}</div>
          )}
        </div>
        <p className="text-xs text-fg-muted">{t("docMarkdownHint")}</p>
      </div>
      {m.isError && !conflict && <ErrorState error={m.error} />}
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="ghost" onClick={() => onDone()}>{t("cancel")}</Button>
        <Button id="doc-save" variant="primary" loading={m.isPending} onClick={save} aria-keyshortcuts={doc ? "Control+S" : undefined}>
          {doc ? t("save") : t("docCreate")}
        </Button>
      </div>
    </section>
  );
}
