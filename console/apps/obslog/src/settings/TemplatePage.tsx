/** How a volcano's reports are laid out: the page, its blocks in order, and the page as it prints with the last period's data. */
import { useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router";
import { ArrowDown, ArrowLeft, ArrowUp, ChevronDown, ChevronRight, Download, FileText, Plus, RefreshCw, Trash2, Upload } from "lucide-react";
import { useLocale, useNotify } from "@openkaldera/app-sdk";
import { Alert, Button, Card, CardHeader, Checkbox, ConfirmDialog, EmptyState, ErrorState, FormField, IconButton, Input, Loading, MultiSelect, PageHeader, Select, Textarea } from "@openkaldera/ui";
import { useDeleteTemplate, usePicture, usePreview, useSaveTemplate, useTemplate, type TemplateInput } from "../api/hooks";
import { BLOCK_TYPES, CHART_SHOWS, FILLS, layoutSchema, REPORT_KINDS, TABLE_SHOWS, templateSchema, type Block, type BlockType, type Fill, type Report, type ReportDocument, type Template, type Volcano } from "../api/schemas";
import { exampleTemplate } from "../document/example";
import { Paper, Sheet } from "../document/Paper";
import { PictureButton } from "../document/PictureButton";
import { ValuePicker } from "../document/ValuePicker";
import { op } from "../shared/paths";
import { useVolcano } from "../shared/volcano";
import { useOT, type OT } from "../text";

const fileSchema = layoutSchema.extend({ kinds: templateSchema.shape.kinds });

export function TemplatePage() {
  const t = useOT();
  const { query, volcano } = useVolcano();
  const q = useTemplate(volcano?.id ?? "");
  if (query.isPending || (volcano && q.isPending)) return <Loading label={t("loading")} />;
  if (query.isError) return <ErrorState error={query.error} onRetry={() => query.refetch()} />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  if (!volcano) return <EmptyState title={t("noVolcano")} description={t("noVolcanoBody")} headingLevel={1} />;
  return <TemplateStart key={`${volcano.id}-${q.data?.version ?? 0}`} volcano={volcano} saved={q.data ?? null} />;
}

function TemplateStart({ volcano, saved }: { volcano: Volcano; saved: Template | null }) {
  const t = useOT();
  const locale = useLocale();
  const [start, setStart] = useState<TemplateInput | null>(saved);
  if (start) return <TemplateEditor volcano={volcano} saved={saved} start={start} />;
  return (
    <>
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
    </>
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
  const { mutate: fill } = preview;
  useEffect(() => fill(start), [fill, start]);
  const [open, setOpen] = useState<string | null>(null);
  const [adding, setAdding] = useState<BlockType>("text");
  const [asking, setAsking] = useState(false);
  const set = (p: Partial<TemplateInput>) => setX((v) => ({ ...v, ...p }));
  const setBlock = (id: string, p: Partial<Block>) => set({ blocks: x.blocks.map((b) => (b.id === id ? { ...b, ...p } : b)) });
  const move = (i: number, by: number) => {
    const blocks = [...x.blocks];
    const [b] = blocks.splice(i, 1);
    blocks.splice(i + by, 0, b!);
    set({ blocks });
  };
  const add = () => {
    const b = newBlock(adding);
    set({ blocks: [...x.blocks, b] });
    setOpen(b.id);
  };
  const dirty = !saved || JSON.stringify(x) !== JSON.stringify(start);
  const why = !x.title.trim() ? t("needTemplateName") : !x.kinds.length ? t("needKind") : !x.blocks.length ? t("needBlock") : !dirty ? t("nothingChanged") : undefined;
  const filled = preview.data?.document;
  const values = filled?.values ?? {};

  const download = () => {
    const { volcano: _v, version: _n, ...rest } = x;
    const file = fileSchema.parse({ ...rest, letterhead: { ...rest.letterhead, logo: "" } });
    const url = URL.createObjectURL(new Blob([JSON.stringify(file, null, 2)], { type: "application/json" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = "report-template.json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <>
      <Header
        volcano={volcano}
        actions={
          <>
            <ImportButton onRead={(f) => set({ ...f, letterhead: { ...f.letterhead, logo: x.letterhead.logo } })} />
            <Button onClick={download}>
              <Download aria-hidden className="size-4" />
              {t("exportTemplate")}
            </Button>
            <Button variant="primary" loading={save.isPending} disabled={!!why} disabledReason={why} onClick={() => save.mutate(x, { onSuccess: () => notify({ type: "success", header: t("templateSaved") }) })}>
              {t("saveTemplate")}
            </Button>
          </>
        }
      />
      {save.isError && <div className="mb-4"><ErrorState error={save.error} /></div>}
      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 xl:grid-cols-[minmax(24rem,2fr)_3fr]">
        <div className="flex min-w-0 flex-col gap-4">
          <PageCard x={x} set={set} />
          <Card>
            <CardHeader title={t("blocksTitle")} description={t("blocksHint")} />
            <ol className="divide-y divide-line">
              {x.blocks.map((b, i) => {
                const on = open === b.id;
                const name = `${i + 1}. ${t(`block_${b.type}`)}`;
                return (
                  <li key={b.id} className="px-3 py-1.5">
                    <div className="flex items-center gap-1">
                      <button type="button" aria-expanded={on} onClick={() => setOpen(on ? null : b.id)} className="flex min-h-8 min-w-0 flex-1 items-center gap-2 rounded-md text-start text-sm">
                        {on ? <ChevronDown aria-hidden className="size-4 shrink-0 text-fg-muted" /> : <ChevronRight aria-hidden className="size-4 shrink-0 text-fg-muted" />}
                        <span className="shrink-0 font-medium text-fg">{name}</span>
                        <span className="min-w-0 truncate text-fg-muted">{summary(t, b)}</span>
                      </button>
                      <IconButton icon={ArrowUp} label={t("moveUp", { what: name })} disabled={i === 0} onClick={() => move(i, -1)} />
                      <IconButton icon={ArrowDown} label={t("moveDown", { what: name })} disabled={i === x.blocks.length - 1} onClick={() => move(i, 1)} />
                      <IconButton icon={Trash2} label={t("removeBlock", { what: name })} onClick={() => set({ blocks: x.blocks.filter((y) => y.id !== b.id) })} />
                    </div>
                    {on && <BlockFields b={b} values={values} lines={filled?.lines ?? []} onChange={(p) => setBlock(b.id, p)} />}
                  </li>
                );
              })}
            </ol>
            <div className="flex flex-wrap items-end gap-2 border-t border-line p-3">
              <FormField label={t("addBlockType")}>
                <Select width="auto" value={adding} onChange={(e) => setAdding(e.target.value as BlockType)} options={BLOCK_TYPES.map((b) => ({ value: b, label: t(`block_${b}`) }))} />
              </FormField>
              <Button onClick={add}>
                <Plus aria-hidden className="size-4" />
                {t("addBlock")}
              </Button>
            </div>
          </Card>
          {saved && (
            <div>
              <Button variant="danger" onClick={() => setAsking(true)}>
                <Trash2 aria-hidden className="size-4" />
                {t("deleteTemplate")}
              </Button>
            </div>
          )}
        </div>
        <div className="flex min-w-0 flex-col gap-3">
          <Card className="flex flex-wrap items-center justify-between gap-3 p-3">
            <p className="min-w-0 flex-1 basis-56 text-sm text-fg-muted">{t("previewNote")}</p>
            <Button loading={preview.isPending} disabled={!x.kinds.length || !x.title.trim()} onClick={() => fill(x)}>
              <RefreshCw aria-hidden className="size-4" />
              {t("readAgain")}
            </Button>
          </Card>
          {preview.isError && <ErrorState error={preview.error} />}
          <Preview x={x} report={preview.data ?? emptyReport(volcano, x)} />
        </div>
      </div>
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

function Preview({ x, report }: { x: TemplateInput; report: Report }) {
  const t = useOT();
  const data = report.document;
  const doc: ReportDocument = {
    title: x.title, language: x.language, letterhead: x.letterhead, footer: x.footer, blocks: x.blocks,
    values: data?.values ?? {}, trend: data?.trend ?? null, lines: data?.lines ?? [], type_names: data?.type_names ?? {}, previous: data?.previous ?? null,
  };
  return (
    <Sheet>
      <Paper
        doc={doc}
        report={report}
        wrap={(b, node) => (b.fill === "write" ? <p className="rounded-md border border-dashed border-line px-3 py-2 text-sm italic text-fg-muted">{t("writtenEachTime", { hint: b.hint ?? "" })}</p> : node)}
      />
      {x.footer && <p className="mt-8 border-t border-line pt-2 text-xs text-fg-muted">{x.footer}</p>}
    </Sheet>
  );
}

/** Stands in until the preview has read the last period, so the layout shows at once. */
const emptyReport = (v: Volcano, x: TemplateInput): Report => {
  const now = new Date().toISOString();
  return {
    id: "", volcano: v.id, volcano_name: v.display_name, kind: x.kinds[0] ?? "weekly", period_start: now, period_end: now, timezone: v.timezone, version: 1, corrects: null, correction_note: "",
    corrected_by: null, status: "draft", narrative: "", recommendations: "", document: null, data: null, created_by: "", created_at: now, submitted_by: "", signed_by: "", signed_at: null,
    return_comment: "", publication: null, history: [],
  };
};

function PageCard({ x, set }: { x: TemplateInput; set: (p: Partial<TemplateInput>) => void }) {
  const t = useOT();
  const logo = usePicture(x.letterhead.logo);
  const head = (p: Partial<TemplateInput["letterhead"]>) => set({ letterhead: { ...x.letterhead, ...p } });
  return (
    <Card>
      <CardHeader title={t("pageTitle")} />
      <div className="flex flex-col gap-3 p-4">
        <FormField stretch label={t("fTemplateName")}>
          <Input value={x.title} maxLength={200} onChange={(e) => set({ title: e.target.value })} />
        </FormField>
        <fieldset>
          <legend className="mb-1 text-sm font-semibold text-fg">{t("fUsedFor")}</legend>
          <div className="flex flex-wrap gap-x-4 gap-y-1">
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
        <FormField stretch label={t("fLetterhead")} description={t("fLetterheadHint")}>
          <Textarea rows={3} value={x.letterhead.lines.join("\n")} onChange={(e) => head({ lines: e.target.value === "" ? [] : e.target.value.split("\n").slice(0, 8) })} />
        </FormField>
        <div className="flex flex-wrap items-center gap-3">
          {logo.data && <img src={logo.data} alt={t("logo")} className="h-12 w-auto rounded-sm bg-white object-contain p-1" />}
          <PictureButton label={t(x.letterhead.logo ? "changeLogo" : "chooseLogo")} onPicture={(id) => head({ logo: id })} />
          {x.letterhead.logo && <Button size="sm" variant="ghost" onClick={() => head({ logo: "" })}>{t("removeLogo")}</Button>}
        </div>
        <FormField stretch label={t("fFooter")} description={t("fFooterHint")}>
          <Input value={x.footer} maxLength={300} onChange={(e) => set({ footer: e.target.value })} />
        </FormField>
      </div>
    </Card>
  );
}

function BlockFields({ b, values, lines, onChange }: { b: Block; values: Record<string, string>; lines: ReportDocument["lines"]; onChange: (p: Partial<Block>) => void }) {
  const t = useOT();
  const area = useRef<HTMLTextAreaElement>(null);
  if (b.type === "letterhead" || b.type === "page_break") return <p className="pb-2 ps-6 text-sm text-fg-muted">{t(`${b.type}_note`)}</p>;
  const shows = b.type === "table" ? TABLE_SHOWS : b.type === "chart" ? CHART_SHOWS : null;
  const known = new Set(lines.map((l) => l.id));
  return (
    <div className="flex flex-col gap-3 pb-3 ps-6 pt-1">
      {b.type === "text" && (
        <>
          <FormField label={t("fFill")} description={t(`fill_${b.fill ?? "standard"}_hint`)}>
            <Select value={b.fill ?? "standard"} onChange={(e) => onChange({ fill: e.target.value as Fill, ...(e.target.value === "write" ? { text: "" } : {}) })} options={FILLS.map((f) => ({ value: f, label: t(`fill_${f}`) }))} />
          </FormField>
          {b.fill !== "standard" && (
            <FormField stretch label={t("fHint")}>
              <Input value={b.hint ?? ""} maxLength={500} onChange={(e) => onChange({ hint: e.target.value })} />
            </FormField>
          )}
        </>
      )}
      {shows && (
        <FormField label={t("fShow")}>
          <Select width="auto" value={b.show ?? shows[0]} onChange={(e) => onChange({ show: e.target.value, ...(e.target.value === "lines" ? {} : { lines: undefined }) })} options={shows.map((s) => ({ value: s, label: t(`show_${s}`) }))} />
        </FormField>
      )}
      {b.show === "lines" && (
        <FormField label={t("fLines")} description={lines.length ? undefined : t("linesAfterPreview")}>
          <MultiSelect label={t("fLines")} max={12} value={b.lines ?? []} onChange={(v) => onChange({ lines: v })} options={[...lines.map((l) => ({ value: l.id, label: l.title || l.id })), ...(b.lines ?? []).filter((id) => !known.has(id)).map((id) => ({ value: id, label: id }))]} />
        </FormField>
      )}
      {b.type === "chart" && (b.show === "quakes" || b.show === "lines") && (
        <FormField label={t("fDays")} description={t("fDaysHint")}>
          <Input type="number" min={0} max={180} value={b.days ?? 0} onChange={(e) => onChange({ days: Math.min(180, Math.max(0, Math.round(Number(e.target.value) || 0))) })} />
        </FormField>
      )}
      {b.type === "heading" && <Checkbox checked={b.show === "title"} onChange={(on) => onChange({ show: on ? "title" : undefined })}>{t("fIsTitle")}</Checkbox>}
      {b.fill !== "write" && (
        <>
          <FormField stretch label={t(`edit_${b.type}`)} description={b.type === "text" ? t("textMarks") : undefined}>
            <Textarea ref={area} rows={b.type === "text" ? 6 : 2} maxLength={8000} value={b.text} onChange={(e) => onChange({ text: e.target.value })} />
          </FormField>
          {Object.keys(values).length > 0 && <ValuePicker values={values} text={b.text} area={area} onChange={(text) => onChange({ text })} />}
        </>
      )}
    </div>
  );
}

const newBlock = (type: BlockType): Block => ({
  id: `b-${Math.random().toString(36).slice(2, 10)}`,
  type,
  text: "",
  ...(type === "text" ? { fill: "write" as const } : {}),
  ...(type === "table" || type === "chart" ? { show: "quakes" } : {}),
});

function summary(t: OT, b: Block): string {
  if (b.type === "table" || b.type === "chart") return t(`show_${b.show ?? "quakes"}` as "show_quakes");
  if (b.fill === "write") return [t("fill_write"), b.hint].filter(Boolean).join(": ");
  return b.text.replaceAll("**", "").split("\n").filter(Boolean)[0] ?? "";
}

type FileLayout = ReturnType<typeof fileSchema.parse>;

function ImportButton({ onRead }: { onRead: (x: FileLayout) => void }) {
  const t = useOT();
  const input = useRef<HTMLInputElement>(null);
  const [bad, setBad] = useState(false);
  const read = async (file?: File) => {
    if (!file) return;
    try {
      const x = fileSchema.parse(JSON.parse(await file.text()));
      setBad(false);
      onRead({ ...x, letterhead: { ...x.letterhead, logo: "" } });
    } catch {
      setBad(true);
    }
  };
  return (
    <>
      <Button onClick={() => input.current?.click()}>
        <Upload aria-hidden className="size-4" />
        {t("importTemplate")}
      </Button>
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
      {bad && <Alert type="error" header={t("notATemplate")} />}
    </>
  );
}
