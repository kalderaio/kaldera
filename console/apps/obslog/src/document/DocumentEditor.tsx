/** The report as it will print, edited in place, beside the list of what must be done before it can be submitted. */
import { useRef, useState, type ReactNode } from "react";
import { Check, CircleAlert, CircleCheck, EyeOff, Pencil, Undo2 } from "lucide-react";
import { Button, Card, CardHeader, Checkbox, FormField, IconButton, Textarea } from "@openkaldera/ui";
import type { BlockEdit } from "../api/hooks";
import type { Block, Report, ReportDocument } from "../api/schemas";
import { useOT, type OT } from "../text";
import { pieces, type Todo } from "./fill";
import { Paper, Sheet } from "./Paper";
import { PictureButton } from "./PictureButton";
import { ValuePicker } from "./ValuePicker";

type Change = Omit<BlockEdit, "id">;

export function DocumentEditor({ report, doc, todo, onEdit, extra }: { report: Report; doc: ReportDocument; todo: Todo[]; onEdit: (id: string, change: Change) => void; extra?: ReactNode }) {
  const t = useOT();
  const [open, setOpen] = useState(() => new Set(doc.blocks.filter((b) => b.fill === "write" && !b.text.trim() && !b.skipped).map((b) => b.id)));
  const toggle = (id: string, on: boolean) =>
    setOpen((s) => {
      const next = new Set(s);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  const jump = (x: Todo) => {
    if (x.why === "missing" || x.why === "empty") toggle(x.id, true);
    requestAnimationFrame(() => {
      const el = document.getElementById(`block-${x.id}`);
      el?.scrollIntoView({ block: "center", behavior: "smooth" });
      el?.querySelector<HTMLElement>(x.why === "confirm" ? "input[type=checkbox]" : "textarea, button")?.focus({ preventScroll: true });
    });
  };
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 xl:grid-cols-[minmax(0,1fr)_20rem]">
      <div className="flex flex-col gap-4 xl:sticky xl:top-4 xl:order-2">
        <Card>
          <CardHeader title={t("todoTitle")} description={todo.length ? t("todoCount", { count: todo.length }) : undefined} />
          {todo.length === 0 ? (
            <p className="flex items-center gap-2 p-4 text-sm text-ok">
              <CircleCheck aria-hidden className="size-4 shrink-0" />
              {t("todoNone")}
            </p>
          ) : (
            <ul className="flex flex-col p-2">
              {todo.map((x) => (
                <li key={x.id}>
                  <button type="button" onClick={() => jump(x)} className="flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-start text-sm hover:bg-surface-2">
                    <CircleAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-warn" />
                    <span className="min-w-0">
                      <span className="block text-fg">{t(`todo_${x.why}`, { code: x.code ?? "" })}</span>
                      <span className="block truncate text-xs text-fg-muted">{blockName(t, doc, x.id)}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Card>
        {extra}
      </div>
      <Sheet>
        <Paper
          doc={doc}
          report={report}
          wrap={(b, node) => (
            <Editable key={b.id} b={b} doc={doc} open={open.has(b.id)} waiting={todo.some((x) => x.id === b.id)} onOpen={(on) => toggle(b.id, on)} onEdit={(c) => onEdit(b.id, c)}>
              {node}
            </Editable>
          )}
        />
      </Sheet>
    </div>
  );
}

/** The section a block is in, and how it starts. */
function blockName(t: OT, doc: ReportDocument, id: string): string {
  const i = doc.blocks.findIndex((b) => b.id === id);
  const b = doc.blocks[i];
  if (!b) return "";
  const heading = doc.blocks.slice(0, i).reverse().find((x) => x.type === "heading")?.text ?? "";
  const own = b.text || b.hint || t(`block_${b.type}`);
  return [heading, own].filter(Boolean).map((s) => pieces(s, doc.values).map((p) => p.text).join("").replaceAll("**", "").split("\n")[0]).join(" · ");
}

function Editable({ b, doc, open, waiting, onOpen, onEdit, children }: { b: Block; doc: ReportDocument; open: boolean; waiting: boolean; onOpen: (on: boolean) => void; onEdit: (c: Change) => void; children: ReactNode }) {
  const t = useOT();
  const area = useRef<HTMLTextAreaElement>(null);
  if (b.type === "letterhead" || b.type === "page_break") return children;
  const kind = t(`block_${b.type}`);
  if (b.skipped)
    return (
      <div id={`block-${b.id}`} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-dashed border-line px-3 py-2 text-sm text-fg-muted">
        <span className="min-w-0 flex-1 truncate line-through">{b.text.split("\n")[0] || kind}</span>
        <Button size="sm" variant="ghost" onClick={() => onEdit({ skipped: false })}>
          <Undo2 aria-hidden className="size-4" />
          {t("putBack")}
        </Button>
      </div>
    );
  const setText = (text: string) => onEdit(b.fill === "confirm" ? { text, confirmed: false } : { text });
  return (
    <div id={`block-${b.id}`} className={`relative scroll-mt-20 ${waiting ? "-ms-3 border-s-3 border-warn ps-[calc(0.75rem-3px)]" : ""}`}>
      {open ? (
        <div className="flex flex-col gap-3 rounded-md border border-line bg-surface-2 p-3 text-sm">
          <FormField stretch label={t(`edit_${b.type}`)} description={b.hint || undefined}>
            <Textarea ref={area} rows={Math.min(16, Math.max(b.type === "text" ? 5 : 2, b.text.split("\n").length + Math.floor(b.text.length / 90) + 1))} maxLength={8000} value={b.text} onChange={(e) => setText(e.target.value)} />
          </FormField>
          <div className="flex flex-wrap items-end justify-between gap-3">
            <ValuePicker values={doc.values} text={b.text} area={area} onChange={setText} />
            <Button size="sm" onClick={() => onOpen(false)}>
              <Check aria-hidden className="size-4" />
              {t("doneEditing")}
            </Button>
          </div>
        </div>
      ) : (
        <>
          {b.type === "text" && !b.text.trim() ? <p className="text-sm italic text-fg-muted">{b.hint || t("todo_empty")}</p> : children}
          <div className="flex justify-end sm:absolute sm:start-full sm:-top-1 sm:ms-0.5">
            <IconButton icon={Pencil} label={t("editBlock", { what: kind })} onClick={() => onOpen(true)} />
            <IconButton icon={EyeOff} label={t("leaveOut", { what: kind })} onClick={() => onEdit({ skipped: true })} />
          </div>
        </>
      )}
      {b.type === "picture" && (
        <div className="mt-2 flex flex-wrap items-start justify-center gap-2">
          <PictureButton label={t(b.picture ? "changePicture" : "choosePicture")} onPicture={(picture) => onEdit({ picture })} />
        </div>
      )}
      {b.fill === "confirm" && (
        <div className={`mt-2 rounded-md px-3 py-1.5 ${b.confirmed ? "bg-ok-soft" : "bg-warn-soft"}`}>
          <Checkbox checked={!!b.confirmed} onChange={(confirmed) => onEdit({ confirmed })}>{t("stillRight")}</Checkbox>
        </div>
      )}
    </div>
  );
}
