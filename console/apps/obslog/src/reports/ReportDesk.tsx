/** A report laid out by its template: written on the page itself, saved as it is typed, with what is left to do beside it. */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { CircleAlert, CircleCheck, Undo2 } from "lucide-react";
import { Alert, Button, Checkbox, SegmentedControl } from "@openkaldera/ui";
import type { Block, Report, ReportDocument } from "../api/schemas";
import { todos, type Todo } from "../document/fill";
import { plain } from "../document/marks";
import { PrintSheet } from "../document/PrintSheet";
import { BlockOptions, Section } from "../editor/BlockOptions";
import { setAttrs } from "../editor/commands";
import { toNode } from "../editor/schema";
import type { Editor } from "../editor/useEditor";
import { DeskFrame, DocumentDesk } from "../editor/Workspace";
import { op } from "../shared/paths";
import { useOT, type OT } from "../text";
import type { SaveState } from "./useAutosave";

export type DeskView = "report" | "data" | "history";

export function ReportDesk({ r, editing, blocks, saved, saveState, dataKey, title, printName, meta, actions, notice, extra, data, history, onChange, onSave, onReload }: {
  r: Report;
  editing: boolean;
  blocks: Block[];
  saved: Block[];
  saveState: SaveState;
  dataKey: number;
  title: string;
  printName: string;
  meta: ReactNode;
  actions: ReactNode;
  notice: ReactNode;
  extra?: ReactNode;
  data: ReactNode;
  history: ReactNode;
  onChange: (blocks: Block[]) => void;
  onSave: () => void;
  onReload: () => void;
}) {
  const t = useOT();
  const [view, setView] = useState<DeskView>("report");
  const [start] = useState(blocks);
  const doc: ReportDocument = { ...r.document!, blocks };
  const left = todos(blocks, doc.values);
  const save = useRef(onSave);
  save.current = onSave;
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== "s") return;
      e.preventDefault();
      save.current();
    };
    if (!editing) return;
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [editing]);
  const [data0] = useState(r.document!);
  return (
    <>
      <DeskFrame
        back={op(`reports?volcano=${encodeURIComponent(r.volcano)}`)}
        backLabel={t("backToReports")}
        name={<h1 className="truncate text-base font-semibold text-fg">{title}</h1>}
        meta={
          <>
            {meta}
            {editing && <span role="status" className={saveState === "failed" || saveState === "conflict" ? "font-medium text-bad" : ""}>{t(`save_${saveState}`)}</span>}
            {editing && saveState === "failed" && <Button size="xs" variant="link" onClick={onSave}>{t("tryAgain")}</Button>}
          </>
        }
        tabs={<SegmentedControl label={t("deskViews")} value={view} onChange={setView} options={[{ value: "report", label: t("viewReport") }, { value: "data", label: t("viewData") }, { value: "history", label: t("historyTitle") }]} />}
        actions={actions}
      >
        <div className={view === "report" ? "flex min-h-0 flex-1 flex-col" : "hidden"}>
          <DocumentDesk
            mode="report"
            editable={editing && saveState !== "conflict"}
            data={{ doc: { ...doc, blocks: start, letterhead: data0.letterhead }, report: r }}
            known={saved}
            dataKey={dataKey}
            onChange={onChange}
            notice={saveState === "conflict" ? <Alert type="warning" header={t("conflictTitle")} action={<Button size="sm" onClick={onReload}>{t("loadLatest")}</Button>}>{t("conflictBody")}</Alert> : notice}
            sideLabel={t("todoTitle")}
            side={editing ? (ed) => (
              <>
                <Todos ed={ed} doc={doc} todo={left} />
                <BlockOptions ed={ed} doc={doc} />
                <LeftOut ed={ed} doc={doc} />
                {extra && <div className="p-4">{extra}</div>}
              </>
            ) : undefined}
          />
        </div>
        {view !== "report" && <div className="min-h-0 flex-1 overflow-y-auto bg-canvas p-4"><div className="mx-auto flex max-w-6xl flex-col gap-4">{view === "data" ? data : history}</div></div>}
      </DeskFrame>
      <PrintSheet doc={doc} report={r} name={printName} />
    </>
  );
}

function Todos({ ed, doc, todo }: { ed: Editor; doc: ReportDocument; todo: Todo[] }) {
  const t = useOT();
  const confirm = doc.blocks.filter((b) => b.fill === "confirm" && !b.skipped);
  const tick = (id: string, confirmed: boolean) => {
    if (!ed.view) return;
    const { state, dispatch } = ed.view;
    state.doc.forEach((n, pos) => {
      if (n.attrs.id === id) setAttrs(pos, { confirmed })(state, dispatch);
    });
  };
  const rest = todo.filter((x) => x.why !== "confirm");
  return (
    <Section title={t("todoTitle")} note={todo.length ? t("todoCount", { count: todo.length }) : undefined}>
      {todo.length === 0 && (
        <p className="flex items-center gap-2 text-sm text-ok">
          <CircleCheck aria-hidden className="size-4 shrink-0" />
          {t("todoNone")}
        </p>
      )}
      {(rest.length > 0 || confirm.length > 0) && (
        <ul className="-mx-2 flex flex-col gap-1">
          {rest.map((x) => (
            <li key={x.id}>
              <button type="button" onClick={() => ed.goTo(x.id)} className="flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-start text-sm hover:bg-surface-2">
                <CircleAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-warn" />
                <span className="min-w-0">
                  <span className="block text-fg">{t(`todo_${x.why}`, { code: x.code ?? "" })}</span>
                  <span className="block truncate text-xs text-fg-muted">{blockName(t, doc, x.id)}</span>
                </span>
              </button>
            </li>
          ))}
          {confirm.map((b) => (
            <li key={b.id} className={`rounded-md px-2 py-2 text-sm ${b.confirmed ? "bg-ok-soft" : "bg-warn-soft"}`}>
              <button type="button" onClick={() => ed.goTo(b.id)} className="mb-1.5 block w-full text-start hover:underline">
                <span className="block font-medium text-fg">{sectionOf(doc, b.id) || t("todo_confirm")}</span>
                <span className="line-clamp-2 text-xs text-fg-muted">{plain(b.text, doc.values)}</span>
              </button>
              <Checkbox checked={!!b.confirmed} onChange={(on) => tick(b.id, on)}>{t("stillRight")}</Checkbox>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

function LeftOut({ ed, doc }: { ed: Editor; doc: ReportDocument }) {
  const t = useOT();
  const out = doc.blocks.filter((b) => b.skipped && b.type !== "page_break");
  if (!out.length) return null;
  const putBack = (b: Block) => {
    if (!ed.view) return;
    const { state } = ed.view;
    const before = new Set(doc.blocks.slice(0, doc.blocks.indexOf(b)).map((x) => x.id));
    let at = 0;
    state.doc.forEach((n, pos) => {
      if (before.has(n.attrs.id as string)) at = pos + n.nodeSize;
    });
    ed.run((s, d) => (d?.(s.tr.insert(at, toNode({ ...b, skipped: false }, doc.letterhead, "report")).scrollIntoView()), true));
  };
  return (
    <Section title={t("leftOutTitle")} note={t("leftOutNote")}>
      <ul className="flex flex-col gap-1">
        {out.map((b) => (
          <li key={b.id} className="flex items-center gap-2 text-sm">
            <span className="min-w-0 flex-1 truncate text-fg-muted">{plain(b.text, doc.values).trim() || b.hint || t(`block_${b.type}`)}</span>
            <Button size="xs" variant="ghost" aria-label={t("putBackWhat", { what: plain(b.text, doc.values).slice(0, 40) || t(`block_${b.type}`) })} onClick={() => putBack(b)}>
              <Undo2 aria-hidden className="size-3.5" />
              {t("putBack")}
            </Button>
          </li>
        ))}
      </ul>
    </Section>
  );
}

const sectionOf = (doc: ReportDocument, id: string) => {
  const i = doc.blocks.findIndex((b) => b.id === id);
  const h = doc.blocks.slice(0, i).reverse().find((x) => x.type === "heading" && !x.skipped);
  return h ? plain(h.text, doc.values) : "";
};

/** The section a block is in, and how it starts. */
function blockName(t: OT, doc: ReportDocument, id: string): string {
  const b = doc.blocks.find((x) => x.id === id);
  if (!b) return "";
  const own = b.text ? plain(b.text, doc.values) : b.hint || t(`block_${b.type}`);
  return [sectionOf(doc, id), own].filter(Boolean).join(" · ");
}

/** Whether a table or chart on the page needs data the report does not hold yet. */
export function needsData(blocks: Block[], doc: ReportDocument): string {
  return blocks.filter((b) => !b.skipped).flatMap((b) => {
    if (b.type === "chart" && b.show === "quakes" && b.days && (doc.trend?.days.length ?? 0) < b.days) return [`${b.id}:${b.days}`];
    if (b.show === "lines" && (b.lines ?? []).some((id) => !doc.lines.find((l) => l.id === id)?.t.length)) return [`${b.id}:${b.lines!.join()}:${b.days ?? 0}`];
    return [];
  }).join(" ");
}
