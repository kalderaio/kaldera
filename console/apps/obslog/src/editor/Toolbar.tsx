/** The bar above the page: what a word processor offers for the words, and what a report adds. */
import type { ReactNode } from "react";
import { clsx } from "clsx";
import { AlignCenter, AlignJustify, AlignLeft, AlignRight, Bold, Braces, ChevronDown, Italic, List, ListOrdered, Plus, Redo2, RemoveFormatting, Underline, Undo2, type LucideIcon } from "lucide-react";
import { toggleMark } from "prosemirror-commands";
import { redo, redoDepth, undo, undoDepth } from "prosemirror-history";
import type { MarkType } from "prosemirror-model";
import type { Command, EditorState } from "prosemirror-state";
import { Select } from "@openkaldera/ui";
import { useOT } from "../text";
import { alignOf, inList, setAlign, setStyle, styleOf, toggleList, type StyleName } from "./commands";
import { blockMenu } from "./insert";
import { Menu } from "@openkaldera/ui";
import { schema } from "./schema";
import type { Editor } from "./useEditor";

const mac = typeof navigator !== "undefined" && /Mac|iP/.test(navigator.platform);
export const key = (s: string) => (mac ? s.replace("Ctrl+", "⌘").replace("Alt+", "⌥").replace("Shift+", "⇧") : s);

const markOn = (s: EditorState, m: MarkType) => (s.selection.empty ? !!m.isInSet(s.storedMarks ?? s.selection.$from.marks()) : s.doc.rangeHasMark(s.selection.from, s.selection.to, m));
const clear: Command = (s, dispatch) => {
  dispatch?.(s.tr.removeMark(s.selection.from, s.selection.to).setStoredMarks([]));
  return true;
};

export type Zoom = "fit" | number;

export function Toolbar({ ed, zoom, onZoom, onValue }: { ed: Editor; zoom: Zoom; onZoom?: (z: Zoom) => void; onValue: () => void }) {
  const t = useOT();
  const s = ed.state;
  if (!s) return <div className="h-11 border-b border-line bg-surface" />;
  const align = alignOf(s);
  const tool = (icon: LucideIcon, label: string, shortcut: string, c: Command, on?: boolean) => <Tool icon={icon} label={shortcut ? `${label} (${key(shortcut)})` : label} on={on} disabled={!c(s)} onClick={() => ed.run(c)} />;
  return (
    <div role="toolbar" aria-label={t("toolbar")} className="flex shrink-0 items-center gap-0.5 overflow-x-auto border-b border-line bg-surface px-3 py-1.5 max-lg:sticky max-lg:top-0 max-lg:z-20 lg:flex-wrap">
      <Tool icon={Undo2} label={`${t("undo")} (${key("Ctrl+Z")})`} disabled={!undoDepth(s)} onClick={() => ed.run(undo)} />
      <Tool icon={Redo2} label={`${t("redo")} (${key("Ctrl+Shift+Z")})`} disabled={!redoDepth(s)} onClick={() => ed.run(redo)} />
      <Rule />
      {onZoom && (
        <>
          <div className="w-24 shrink-0"><Select aria-label={t("zoom")} value={String(zoom)} onChange={(e) => onZoom(e.target.value === "fit" ? "fit" : Number(e.target.value))} options={[{ value: "fit", label: t("zoomFit") }, ...[0.5, 0.75, 1, 1.25, 1.5].map((z) => ({ value: String(z), label: `${z * 100}%` }))]} /></div>
          <Rule />
        </>
      )}
      <div className="w-36 shrink-0">
        <Select
            aria-label={t("style")}
          value={styleOf(s) ?? ""}
          disabled={!styleOf(s)}
          onChange={(e) => e.target.value && ed.run(setStyle(e.target.value as StyleName))}
          options={[...(styleOf(s) ? [] : [{ value: "", label: t("styleNone") }]), ...(["text", "title", "section", "sub"] as const).map((v) => ({ value: v, label: t(`style_${v}`) }))]}
        />
      </div>
      <Rule />
      {tool(Bold, t("bold"), "Ctrl+B", toggleMark(schema.marks.b), markOn(s, schema.marks.b))}
      {tool(Italic, t("italic"), "Ctrl+I", toggleMark(schema.marks.i), markOn(s, schema.marks.i))}
      {tool(Underline, t("underline"), "Ctrl+U", toggleMark(schema.marks.u), markOn(s, schema.marks.u))}
      <Rule />
      {tool(AlignLeft, t("alignLeft"), "Ctrl+Shift+L", setAlign(null), align === null)}
      {tool(AlignCenter, t("alignCenter"), "Ctrl+Shift+E", setAlign("center"), align === "center")}
      {tool(AlignRight, t("alignRight"), "Ctrl+Shift+R", setAlign("right"), align === "right")}
      {tool(AlignJustify, t("alignJustify"), "Ctrl+Shift+J", setAlign("justify"), align === "justify")}
      <Rule />
      {tool(List, t("bullets"), "Ctrl+Shift+8", toggleList(schema.nodes.bullet_list), inList(s, schema.nodes.bullet_list))}
      {tool(ListOrdered, t("numbers"), "Ctrl+Shift+7", toggleList(schema.nodes.ordered_list), inList(s, schema.nodes.ordered_list))}
      {tool(RemoveFormatting, t("clearFormat"), "", clear)}
      <Rule />
      <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={onValue} disabled={!s.selection.$from.parent.inlineContent} className={wide}>
        <Braces aria-hidden className="size-4" />
        {t("toolValue")}
      </button>
      <Menu label={t("insert")} className={wide} items={blockMenu(t, ed)}>
        <Plus aria-hidden className="size-4" />
        {t("insert")}
        <ChevronDown aria-hidden className="size-3.5" />
      </Menu>
    </div>
  );
}

const base = "inline-flex shrink-0 items-center justify-center rounded-control focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent disabled:opacity-40";
const wide = `${base} h-8 gap-1.5 whitespace-nowrap px-2.5 text-sm font-medium text-fg hover:bg-surface-2`;
const Rule = (): ReactNode => <span aria-hidden className="mx-1 h-5 w-px shrink-0 bg-line" />;

function Tool({ icon: Icon, label, on, disabled, onClick }: { icon: LucideIcon; label: string; on?: boolean; disabled?: boolean; onClick: () => void }) {
  return (
    <button type="button" aria-label={label} title={label} aria-pressed={on} disabled={disabled} onMouseDown={(e) => e.preventDefault()} onClick={onClick} className={clsx(base, "size-8", on ? "bg-accent-soft text-accent" : "text-fg-muted hover:bg-surface-2 hover:text-fg")}>
      <Icon aria-hidden className="size-4" />
    </button>
  );
}
