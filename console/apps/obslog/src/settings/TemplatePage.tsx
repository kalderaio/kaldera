/** How a volcano's reports are laid out, written on the page itself with the last period's data in it. */
import { useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router";
import { ArrowLeft, Download, FileText, MoreHorizontal, RefreshCw, Trash2, Upload } from "lucide-react";
import { useLocale, useNotify } from "@openkaldera/app-sdk";
import { Alert, Button, Checkbox, ConfirmDialog, EmptyState, ErrorState, FormField, Input, Loading, PageHeader, Select, usePageTitle } from "@openkaldera/ui";
import { useDeleteTemplate, usePicture, usePreview, useSaveTemplate, useTemplate, type TemplateInput } from "../api/hooks";
import { layoutSchema, REPORT_KINDS, templateSchema, type Report, type ReportDocument, type Template, type Volcano } from "../api/schemas";
import { exampleTemplate } from "../document/example";
import { PictureButton } from "../document/PictureButton";
import { BlockOptions, Section } from "../editor/BlockOptions";
import { setAttrs } from "../editor/commands";
import { Menu } from "@openkaldera/ui";
import { schema, toNode } from "../editor/schema";
import type { Editor } from "../editor/useEditor";
import { DeskFrame, DocumentDesk } from "../editor/Workspace";
import { needsData } from "../reports/ReportDesk";
import { op } from "../shared/paths";
import { useVolcano } from "../shared/volcano";
import { useOT } from "../text";

const fileSchema = layoutSchema.extend({ kinds: templateSchema.shape.kinds });
const NO_BLOCKS: never[] = [];

export function TemplatePage() {
  const t = useOT();
  const { query, volcano } = useVolcano();
  const q = useTemplate(volcano?.id ?? "");
  if (query.isPending || (volcano && q.isPending)) return <div className="p-4"><Loading label={t("loading")} /></div>;
  if (query.isError) return <div className="p-4"><ErrorState error={query.error} onRetry={() => query.refetch()} /></div>;
  if (q.isError) return <div className="p-4"><ErrorState error={q.error} onRetry={() => q.refetch()} /></div>;
  if (!volcano) return <div className="p-4"><EmptyState title={t("noVolcano")} description={t("noVolcanoBody")} headingLevel={1} /></div>;
  return <TemplateStart key={volcano.id} volcano={volcano} saved={q.data ?? null} />;
}

function TemplateStart({ volcano, saved }: { volcano: Volcano; saved: Template | null }) {
  const t = useOT();
  const locale = useLocale();
  const [start, setStart] = useState<TemplateInput | null>(saved);
  if (start) return <TemplateEditor volcano={volcano} saved={saved} start={start} />;
  return (
    <div className="p-4 lg:p-6">
      <Header volcano={volcano} />
      <EmptyState
        icon={FileText}
        headingLevel={2}
        title={t("noTemplate")}
        description={t("noTemplateBody")}
        action={
          <div className="flex flex-wrap justify-center gap-2">
            <Button variant="primary" onClick={() => setStart({ ...exampleTemplate(locale === "id" ? "id" : "en"), volcano: volcano.id, version: 0 })}>{t("startExample")}</Button>
            <ImportButton onRead={(x) => setStart({ ...x, volcano: volcano.id, version: 0 })} />
          </div>
        }
      />
    </div>
  );
}

function Header({ volcano, actions }: { volcano: Volcano; actions?: React.ReactNode }) {
  const t = useOT();
  return (
    <PageHeader
      title={t("templateTitle")}
      description={t("templateDescription", { volcano: volcano.display_name || volcano.id })}
      breadcrumbs={
        <Link to={op("settings")} className="inline-flex items-center gap-1 text-link hover:underline">
          <ArrowLeft aria-hidden className="size-3.5" />
          {t("settingsTitle")}
        </Link>
      }
      actions={actions}
    />
  );
}

function TemplateEditor({ volcano, saved, start }: { volcano: Volcano; saved: Template | null; start: TemplateInput }) {
  const t = useOT();
  const notify = useNotify();
  const navigate = useNavigate();
  const save = useSaveTemplate();
  const del = useDeleteTemplate();
  const preview = usePreview();
  const [x, setX] = useState<TemplateInput>(start);
  // An imported layout replaces the page; a new key starts the editor over with it.
  const [page, setPage] = useState({ key: 0, from: start });
  const [bad, setBad] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const [asking, setAsking] = useState(false);
  const [version, setVersion] = useState(start.version);
  const [clean, setClean] = useState(() => (saved ? JSON.stringify(start) : ""));
  const { mutate: fill } = preview;
  const set = (p: Partial<TemplateInput>) => setX((v) => ({ ...v, ...p }));
  usePageTitle(t("templateTitle"));

  const filled = preview.data?.document;
  const report = preview.data ?? emptyReport(volcano, x);
  const doc: ReportDocument = {
    title: x.title, language: x.language, letterhead: x.letterhead, footer: x.footer, blocks: x.blocks,
    values: filled?.values ?? {}, trend: filled?.trend ?? null, lines: filled?.lines ?? [], type_names: filled?.type_names ?? {}, previous: filled?.previous ?? null,
  };
  const readable = !!x.kinds.length && !!x.title.trim() && !!x.blocks.length;
  // Read at the start, then whenever the page shows something the data does not hold yet.
  const needs = `${x.language} ${x.kinds[0] ?? ""} ${filled ? needsData(x.blocks, doc) : ""}`;
  const filledOnce = useRef(false);
  const latest = useRef(x);
  latest.current = x;
  useEffect(() => {
    if (!readable) return;
    const timer = setTimeout(() => fill(latest.current), filledOnce.current ? 800 : 0);
    filledOnce.current = true;
    return () => clearTimeout(timer);
  }, [fill, needs, readable]);

  const dirty = JSON.stringify({ ...x, version: start.version }) !== clean;
  const why = !x.title.trim() ? t("needTemplateName") : !x.kinds.length ? t("needKind") : !x.blocks.length ? t("needBlock") : !dirty ? t("nothingChanged") : undefined;
  const store = () =>
    save.mutate({ ...x, version }, {
      onSuccess: (next) => {
        setVersion(next.version);
        setClean(JSON.stringify({ ...x, version: start.version }));
        notify({ type: "success", header: t("templateSaved") });
      },
    });
  useEffect(() => {
    if (!dirty) return;
    const leave = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", leave);
    return () => window.removeEventListener("beforeunload", leave);
  }, [dirty]);

  const download = () => {
    const { volcano: _v, version: _n, ...rest } = x;
    const out = fileSchema.parse({ ...rest, letterhead: { ...rest.letterhead, logo: "" } });
    const url = URL.createObjectURL(new Blob([JSON.stringify(out, null, 2)], { type: "application/json" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = "report-template.json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const take = (f: FileLayout) => {
    const next = { ...x, ...f, letterhead: { ...f.letterhead, logo: x.letterhead.logo } };
    setX(next);
    setPage((p) => ({ key: p.key + 1, from: next }));
  };

  return (
    <>
      <DeskFrame
        back={op("settings")}
        backLabel={t("settingsTitle")}
        name={
          <h1 className="flex max-w-lg">
            <span className="sr-only">{t("templateTitle")}</span>
            <input
              aria-label={t("fTemplateName")}
              value={x.title}
              maxLength={200}
              placeholder={t("fTemplateName")}
              onChange={(e) => set({ title: e.target.value })}
              className="w-full truncate rounded-control border border-transparent bg-transparent px-1.5 py-0.5 text-base font-semibold text-fg hover:border-line focus:border-accent focus:outline-none"
            />
          </h1>
        }
        meta={
          <span className="px-1.5" role="status">
            {t("templateOf", { volcano: volcano.display_name || volcano.id })} · {t(dirty ? "save_waiting" : "save_saved")}
          </span>
        }
        actions={
          <>
            <Button size="sm" loading={preview.isPending} disabled={!readable} onClick={() => fill(x)}>
              <RefreshCw aria-hidden className="size-4" />
              {t("readAgain")}
            </Button>
            <Menu
              label={t("moreActions")}
              className="flex size-8 items-center justify-center rounded-control border border-control text-fg hover:bg-surface-2"
              items={[
                { key: "in", icon: Upload, label: t("importTemplate"), onSelect: () => file.current?.click() },
                { key: "out", icon: Download, label: t("exportTemplate"), onSelect: download },
                ...(saved ? [{ key: "del", icon: Trash2, label: t("deleteTemplate"), danger: true, rule: true, onSelect: () => setAsking(true) }] : []),
              ]}
            >
              <MoreHorizontal aria-hidden className="size-4" />
            </Menu>
            <Button size="sm" variant="primary" loading={save.isPending} disabled={!!why} disabledReason={why} onClick={store}>
              {t("saveTemplate")}
            </Button>
          </>
        }
      >
        <DocumentDesk
          key={page.key}
          mode="template"
          editable
          data={{ doc: { ...doc, blocks: page.from.blocks, letterhead: page.from.letterhead }, report }}
          known={NO_BLOCKS}
          onChange={(blocks, letterhead) => set({ blocks, ...(letterhead ? { letterhead } : {}) })}
          notice={(save.isError || preview.isError || bad) && (
            <>
              {bad && <Alert type="error" header={t("notATemplate")} onDismiss={() => setBad(false)} />}
              {save.isError && <ErrorState error={save.error} />}
              {preview.isError && <ErrorState error={preview.error} />}
            </>
          )}
          sideLabel={t("options")}
          side={(ed) => (
            <>
              <BlockOptions ed={ed} doc={doc} />
              <PageSetup ed={ed} x={x} set={set} />
            </>
          )}
        />
      </DeskFrame>
      <TemplateFile input={file} onRead={take} onBad={setBad} />
      <ConfirmDialog
        open={asking}
        title={t("deleteTemplateTitle")}
        description={t("deleteTemplateBody")}
        confirmLabel={t("deleteTemplate")}
        cancelLabel={t("cancel")}
        busy={del.isPending}
        error={del.error}
        onCancel={() => setAsking(false)}
        onConfirm={() => del.mutate(volcano.id, { onSuccess: () => navigate(op("settings")) })}
      />
    </>
  );
}

/** Stands in until the preview has read the last period, so the layout shows at once. */
const emptyReport = (v: Volcano, x: TemplateInput): Report => {
  const now = new Date().toISOString();
  return {
    id: "", volcano: v.id, volcano_name: v.display_name, kind: x.kinds[0] ?? "weekly", period_start: now, period_end: now, timezone: v.timezone, version: 1, revision: 0, corrects: null, correction_note: "",
    corrected_by: null, status: "draft", narrative: "", recommendations: "", document: null, data: null, created_by: "", created_at: now, submitted_by: "", signed_by: "", signed_at: null,
    return_comment: "", publication: null, history: [],
  };
};

function PageSetup({ ed, x, set }: { ed: Editor; x: TemplateInput; set: (p: Partial<TemplateInput>) => void }) {
  const t = useOT();
  const logo = usePicture(x.letterhead.logo);
  let head = -1;
  ed.state?.doc.forEach((n, pos) => {
    if (n.type === schema.nodes.letterhead && head < 0) head = pos;
  });
  const setLogo = (id: string) => ed.view && setAttrs(head, { logo: id })(ed.view.state, ed.view.dispatch);
  const addHead = () => ed.run((s, d) => (d?.(s.tr.insert(0, toNode({ id: "letterhead", type: "letterhead", text: "" }, x.letterhead, "template")).scrollIntoView()), true));
  return (
    <Section title={t("pageTitle")}>
      <fieldset>
        <legend className="mb-1 text-sm font-semibold text-fg">{t("fUsedFor")}</legend>
        <div className="grid grid-cols-2 gap-x-4 gap-y-1">
          {REPORT_KINDS.map((k) => (
            <Checkbox key={k} checked={x.kinds.includes(k)} onChange={(on) => set({ kinds: REPORT_KINDS.filter((y) => (y === k ? on : x.kinds.includes(y))) })}>
              {t(`rkind_${k}`)}
            </Checkbox>
          ))}
        </div>
      </fieldset>
      <FormField label={t("fLanguage")} description={t("fLanguageHint")}>
        <Select width="auto" value={x.language} onChange={(e) => set({ language: e.target.value as "en" | "id" })} options={[{ value: "en", label: t("langEn") }, { value: "id", label: t("langId") }]} />
      </FormField>
      <div className="flex flex-col items-start gap-2">
        <h3 className="text-sm font-semibold text-fg">{t("fLetterhead")}</h3>
        {head < 0 ? (
          <Button size="sm" onClick={addHead}>{t("addLetterhead")}</Button>
        ) : (
          <>
            <p className="text-xs text-fg-muted">{t("letterheadHint")}</p>
            <div className="flex flex-wrap items-center gap-3">
              {logo.data && <img src={logo.data} alt={t("logo")} className="h-12 w-auto rounded-sm bg-white object-contain p-1" />}
              <PictureButton label={t(x.letterhead.logo ? "changeLogo" : "chooseLogo")} onPicture={setLogo} />
              {x.letterhead.logo && <Button size="sm" variant="ghost" onClick={() => setLogo("")}>{t("removeLogo")}</Button>}
            </div>
          </>
        )}
      </div>
      <FormField stretch label={t("fFooter")} description={t("fFooterHint")}>
        <Input value={x.footer} maxLength={300} onChange={(e) => set({ footer: e.target.value })} />
      </FormField>
    </Section>
  );
}

type FileLayout = ReturnType<typeof fileSchema.parse>;

function TemplateFile({ input, onRead, onBad }: { input: React.RefObject<HTMLInputElement | null>; onRead: (x: FileLayout) => void; onBad: (bad: boolean) => void }) {
  const read = async (file?: File) => {
    if (!file) return;
    try {
      const x = fileSchema.parse(JSON.parse(await file.text()));
      onBad(false);
      onRead({ ...x, letterhead: { ...x.letterhead, logo: "" } });
    } catch {
      onBad(true);
    }
  };
  return (
    <input
      ref={input}
      type="file"
      accept="application/json,.json"
      className="sr-only"
      tabIndex={-1}
      aria-hidden
      onChange={(e) => {
        void read(e.target.files?.[0]);
        e.target.value = "";
      }}
    />
  );
}

function ImportButton({ onRead }: { onRead: (x: FileLayout) => void }) {
  const t = useOT();
  const input = useRef<HTMLInputElement>(null);
  const [bad, setBad] = useState(false);
  return (
    <>
      <Button onClick={() => input.current?.click()}>
        <Upload aria-hidden className="size-4" />
        {t("importTemplate")}
      </Button>
      <TemplateFile input={input} onRead={onRead} onBad={setBad} />
      {bad && <Alert type="error" header={t("notATemplate")} />}
    </>
  );
}
