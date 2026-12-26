/** What the toolbar, the keys and the menus do to the document. */
import { chainCommands, createParagraphNear, deleteSelection, joinBackward, joinForward, liftEmptyBlock, newlineInCode, selectNodeBackward, selectNodeForward, splitBlock, toggleMark } from "prosemirror-commands";
import { redo, undo } from "prosemirror-history";
import type { Node as PMNode, NodeType } from "prosemirror-model";
import { liftListItem, splitListItem, wrapInList } from "prosemirror-schema-list";
import { NodeSelection, Selection, TextSelection, type Command, type EditorState, type Transaction } from "prosemirror-state";
import type { Fill } from "../api/schemas";
import type { Align } from "../document/marks";
import { newId, schema, type Level } from "./schema";

const N = schema.nodes;

/** The top-level block the selection starts in. */
export function here(state: EditorState): { node: PMNode; pos: number } | null {
  const sel = state.selection;
  if (sel instanceof NodeSelection && sel.$from.depth === 0) return { node: sel.node, pos: sel.from };
  return sel.$from.depth ? { node: sel.$from.node(1), pos: sel.$from.before(1) } : null;
}

export type StyleName = Level | "text";

export function styleOf(state: EditorState): StyleName | null {
  const at = here(state);
  if (at?.node.type === N.heading) return at.node.attrs.level as Level;
  return at?.node.type === N.prose ? "text" : null;
}

const prose = (attrs: Record<string, unknown>, content: PMNode[]) => N.prose.create(attrs, content);

/** Cuts a prose at the child a position is in, and puts nodes in that child's place. */
function replaceChild(tr: Transaction, pos: number, nodes: (child: PMNode) => PMNode[]): number {
  const $p = tr.doc.resolve(pos);
  const node = $p.node(1);
  const index = $p.index(1);
  const kids = node.children;
  const out: PMNode[] = [];
  if (index > 0) out.push(prose(node.attrs, kids.slice(0, index)));
  const start = $p.before(1);
  const at = start + out.reduce((n, x) => n + x.nodeSize, 0);
  out.push(...nodes(kids[index]!));
  if (index < kids.length - 1) out.push(prose({ ...node.attrs, ...(index > 0 ? { id: "" } : {}) }, kids.slice(index + 1)));
  tr.replaceWith(start, start + node.nodeSize, out);
  return at;
}

export const setStyle = (style: StyleName): Command => (state, dispatch) => {
  const { from, to, $from } = state.selection;
  if ($from.depth > 2 && here(state)?.node.type === N.prose && style !== "text") return liftListItem(N.list_item)(state, (tr) => setStyle(style)(state.apply(tr), dispatch && ((t2) => dispatch(join(tr, t2)))));
  const spots: number[] = [];
  state.doc.nodesBetween(from, to, (n, pos, parent) => {
    if (n.type === N.heading || (n.type === N.paragraph && parent?.type === N.prose)) spots.push(pos);
    return n.type === N.prose;
  });
  if (!spots.length) return false;
  if (!dispatch) return true;
  const tr = state.tr;
  const offset = state.selection.$head.parentOffset;
  let caret = -1;
  for (const pos of spots.reverse()) {
    const n = tr.doc.nodeAt(pos)!;
    if (n.type === N.heading) {
      if (style === "text") tr.replaceWith(pos, pos + n.nodeSize, prose({ id: "" }, [N.paragraph.create({ align: n.attrs.align as Align | null }, n.content)]));
      else tr.setNodeMarkup(pos, null, { ...n.attrs, level: style });
      caret = pos + (style === "text" ? 2 : 1);
    } else if (style !== "text") {
      caret = replaceChild(tr, pos + 1, (p) => [N.heading.create({ id: "", level: style, align: p.attrs.align as Align | null }, p.content)]) + 1;
    }
  }
  if (caret >= 0 && spots.length === 1) tr.setSelection(TextSelection.create(tr.doc, Math.min(caret + offset, tr.doc.resolve(caret).end())));
  dispatch(tr.scrollIntoView());
  return true;
};

/** Two transactions as one, so that one undo takes both back. */
function join(a: Transaction, b: Transaction): Transaction {
  for (const s of b.steps) a.step(s);
  return a.setSelection(Selection.fromJSON(a.doc, b.selection.toJSON()));
}

export const setAlign = (align: Align | null): Command => (state, dispatch) => {
  const tr = state.tr;
  let any = false;
  state.doc.nodesBetween(state.selection.from, state.selection.to, (n, pos, parent) => {
    if (n.type !== N.heading && (n.type !== N.paragraph || parent?.type !== N.prose)) return;
    any = true;
    tr.setNodeMarkup(pos, null, { ...n.attrs, align });
  });
  if (any) dispatch?.(tr);
  return any;
};

export function alignOf(state: EditorState): Align | null | undefined {
  const p = state.selection.$from.parent;
  return p.type === N.heading || (p.type === N.paragraph && state.selection.$from.depth === 2) ? ((p.attrs.align as Align | null) ?? null) : undefined;
}

export const inList = (state: EditorState, type: NodeType) => state.selection.$from.depth >= 4 && state.selection.$from.node(2).type === type;

export const toggleList = (type: NodeType): Command => (state, dispatch) => {
  if (inList(state, type)) return liftListItem(N.list_item)(state, dispatch);
  const { $from } = state.selection;
  if ($from.depth >= 4) {
    dispatch?.(state.tr.setNodeMarkup($from.before(2), type));
    return true;
  }
  return wrapInList(type)(state, dispatch);
};

/** Puts a block where the cursor is: in place of an empty paragraph, otherwise after the paragraph or block. */
export const insertBlock = (make: () => PMNode): Command => (state, dispatch) => {
  const at = here(state);
  if (!at) return false;
  if (!dispatch) return true;
  const tr = state.tr;
  const node = make();
  let pos: number;
  if (at.node.type === N.prose && !(state.selection instanceof NodeSelection)) {
    const kids = at.node.children;
    const i = state.selection.$head.index(1);
    const blank = kids[i]!.type === N.paragraph && !kids[i]!.content.size;
    const above = kids.slice(0, blank ? i : i + 1);
    const below = kids.slice(i + 1);
    const attrs = at.node.attrs;
    const parts = [...(above.length ? [prose(attrs, above)] : []), node, ...(below.length ? [prose({ ...attrs, ...(above.length ? { id: "" } : {}) }, below)] : [])];
    tr.replaceWith(at.pos, at.pos + at.node.nodeSize, parts);
    pos = at.pos + (above.length ? parts[0]!.nodeSize : 0);
  } else {
    pos = at.pos + at.node.nodeSize;
    tr.insert(pos, node);
  }
  const end = pos + node.nodeSize;
  if (node.type !== N.prose && node.type !== N.heading && end === tr.doc.content.size) tr.insert(end, prose({ id: "" }, [N.paragraph.create()]));
  if (node.type === N.figure) tr.setSelection(NodeSelection.create(tr.doc, pos));
  else tr.setSelection(Selection.near(tr.doc.resolve(node.isAtom ? Math.min(end, tr.doc.content.size) : pos + 1)));
  dispatch(tr.scrollIntoView());
  return true;
};

export const figure = (attrs: Record<string, unknown>) => () => N.figure.create({ id: newId(), ...attrs }, N.caption.create());
export const heading = (level: Level) => () => N.heading.create({ id: newId(), level });
export const pageBreak = () => N.page_break.create({ id: newId() });
export const signature = () => N.signature.create({ id: newId() });

export const insertValue = (code: string): Command => (state, dispatch) => {
  if (!state.selection.$from.parent.inlineContent) return false;
  dispatch?.(state.tr.replaceSelectionWith(N.value.create({ code })).scrollIntoView());
  return true;
};

/** How the selected paragraphs start in each report. Only they change: the rest of the text is parted from them. */
export const setFill = (fill: Fill): Command => (state, dispatch) => {
  const at = here(state);
  if (at?.node.type !== N.prose || at.node.attrs.fill === fill) return false;
  if (!dispatch) return true;
  const sel = state.selection;
  const whole = sel instanceof NodeSelection;
  const kids = at.node.children;
  const first = whole ? 0 : sel.$from.index(1);
  const last = whole || sel.$to.depth < 1 || sel.$to.before(1) !== at.pos ? kids.length - 1 : sel.$to.index(1);
  const attrs = at.node.attrs;
  const chosen = prose({ ...attrs, id: first > 0 ? "" : attrs.id, fill, hint: fill === "standard" ? "" : attrs.hint }, kids.slice(first, last + 1));
  const parts = [...(first > 0 ? [prose(attrs, kids.slice(0, first))] : []), chosen, ...(last < kids.length - 1 ? [prose({ ...attrs, id: "" }, kids.slice(last + 1))] : [])];
  const tr = state.tr.replaceWith(at.pos, at.pos + at.node.nodeSize, parts);
  const start = at.pos + (first > 0 ? parts[0]!.nodeSize : 0);
  tr.setSelection(Selection.near(tr.doc.resolve(start + 1)));
  dispatch(tr);
  return true;
};

export const setAttrs = (pos: number, attrs: Record<string, unknown>): Command => (state, dispatch) => {
  const n = state.doc.nodeAt(pos);
  if (!n) return false;
  const tr = state.tr.setNodeMarkup(pos, null, { ...n.attrs, ...attrs });
  if (state.selection instanceof NodeSelection && state.selection.from === pos) tr.setSelection(NodeSelection.create(tr.doc, pos));
  dispatch?.(tr);
  return true;
};

export const moveBlock = (by: 1 | -1, at?: number): Command => (state, dispatch) => {
  const from = at ?? here(state)?.pos;
  if (from === undefined) return false;
  const $f = state.doc.resolve(from);
  const node = $f.nodeAfter!;
  const other = by < 0 ? $f.nodeBefore : state.doc.resolve(from + node.nodeSize).nodeAfter;
  if (!other) return false;
  if (!dispatch) return true;
  const to = by < 0 ? from - other.nodeSize : from + other.nodeSize;
  const tr = state.tr.delete(from, from + node.nodeSize).insert(to, node);
  const sel = state.selection;
  if (sel.from >= from && sel.to <= from + node.nodeSize) {
    tr.setSelection(sel instanceof NodeSelection ? NodeSelection.create(tr.doc, sel.from - from + to) : TextSelection.create(tr.doc, sel.anchor - from + to, sel.head - from + to));
  }
  dispatch(tr.scrollIntoView());
  return true;
};

export const removeBlock = (pos: number): Command => (state, dispatch) => {
  const n = state.doc.nodeAt(pos);
  if (!n) return false;
  dispatch?.(state.doc.childCount === 1 ? state.tr.replaceWith(pos, pos + n.nodeSize, prose({ id: "" }, [N.paragraph.create()])) : state.tr.delete(pos, pos + n.nodeSize));
  return true;
};

export const duplicateBlock = (pos: number): Command => (state, dispatch) => {
  const n = state.doc.nodeAt(pos);
  if (!n || n.type === N.letterhead) return false;
  dispatch?.(state.tr.insert(pos + n.nodeSize, n.type.create({ ...n.attrs, id: "" }, n.content)));
  return true;
};

const enter: Command = (state, dispatch) => {
  const { $from, $to } = state.selection;
  const type = $from.parent.type;
  if (state.selection instanceof NodeSelection && $from.depth === 0) {
    if (dispatch) {
      const at = state.selection.to;
      const tr = state.tr.insert(at, prose({ id: "" }, [N.paragraph.create()]));
      dispatch(tr.setSelection(TextSelection.create(tr.doc, at + 2)).scrollIntoView());
    }
    return true;
  }
  if (type === N.signature) return lineBreak(state, dispatch);
  if ((type !== N.heading && type !== N.caption) || !$from.sameParent($to)) return false;
  if (!dispatch) return true;
  const rest = $from.parent.cut($to.parentOffset).content;
  const tr = state.tr;
  if (type === N.heading && !$from.parentOffset && $from.parent.content.size) {
    tr.insert($from.before(1), prose({ id: "" }, [N.paragraph.create()]));
    dispatch(tr.scrollIntoView());
    return true;
  }
  tr.delete($from.pos, $from.end());
  const at = tr.mapping.map($from.after(1));
  tr.insert(at, prose({ id: "" }, [N.paragraph.create(null, rest)]));
  dispatch(tr.setSelection(TextSelection.create(tr.doc, at + 2)).scrollIntoView());
  return true;
};

const lineBreak: Command = (state, dispatch) => {
  const { $from } = state.selection;
  if ($from.parent.type === N.letterline || $from.depth >= 4 || !$from.parent.inlineContent) return false;
  dispatch?.(state.tr.replaceSelectionWith(N.hard_break.create()).scrollIntoView());
  return true;
};

const words = (n: PMNode | null | undefined): n is PMNode => n?.type === N.heading || n?.type === N.prose;

/** Backspace at the start of a heading or a text: its first line joins the end of the text above, as in any word processor. */
const joinUp = (state: EditorState, start: number, dispatch?: (tr: Transaction) => void): boolean => {
  const $s = state.doc.resolve(start);
  const node = $s.nodeAfter;
  const above = $s.nodeBefore;
  if (!words(node) || !words(above)) return false;
  const line = node.type === N.prose ? node.firstChild! : node;
  if (!line.isTextblock) return false;
  const end = Selection.atEnd(above).$head.pos + start - above.nodeSize + 1;
  if (!dispatch) return true;
  const tr = state.tr;
  if (node.type === N.prose && node.childCount > 1) tr.delete(start + 1, start + 1 + line.nodeSize);
  else tr.delete(start, start + node.nodeSize);
  tr.insert(end, line.content);
  tr.setSelection(TextSelection.create(tr.doc, end));
  dispatch(tr.scrollIntoView());
  return true;
};

const backspace: Command = (state, dispatch) => {
  const sel = state.selection;
  if (!sel.empty || !(sel instanceof TextSelection) || sel.$from.parentOffset) return false;
  const { $from } = sel;
  if ($from.depth >= 4 && !$from.index(2)) return liftListItem(N.list_item)(state, dispatch);
  if ($from.depth === 1 && $from.parent.type === N.heading) return joinUp(state, $from.before(1), dispatch);
  if ($from.depth === 2 && $from.node(1).type === N.prose && !$from.index(1)) return joinUp(state, $from.before(1), dispatch);
  return false;
};

const del: Command = (state, dispatch) => {
  const { $from, empty } = state.selection;
  if (!empty || $from.parentOffset < $from.parent.content.size || !words(here(state)?.node)) return false;
  const after = $from.after(1);
  return $from.end(1) - $from.pos <= $from.depth - 1 && joinUp(state, after, dispatch);
};

/** Keeps the block on the caption's side: an empty caption goes back to its figure instead of joining the text above. */
const captionBack: Command = (state, dispatch) => {
  const { $from, empty } = state.selection;
  if (!empty || $from.parent.type !== N.caption || $from.parentOffset) return false;
  dispatch?.(state.tr.setSelection(NodeSelection.create(state.doc, $from.before(1))));
  return true;
};

const tab = (by: 1 | -1): Command => (state, dispatch) => by < 0 && state.selection.$from.depth >= 4 && liftListItem(N.list_item)(state, dispatch);

export const keys: Record<string, Command> = {
  "Mod-z": undo,
  "Mod-y": redo,
  "Mod-Shift-z": redo,
  "Mod-b": toggleMark(schema.marks.b),
  "Mod-i": toggleMark(schema.marks.i),
  "Mod-u": toggleMark(schema.marks.u),
  "Mod-Alt-0": setStyle("text"),
  "Mod-Alt-1": setStyle("title"),
  "Mod-Alt-2": setStyle("section"),
  "Mod-Alt-3": setStyle("sub"),
  "Mod-Shift-7": toggleList(N.ordered_list),
  "Mod-Shift-8": toggleList(N.bullet_list),
  "Mod-Shift-l": setAlign(null),
  "Mod-Shift-e": setAlign("center"),
  "Mod-Shift-r": setAlign("right"),
  "Mod-Shift-j": setAlign("justify"),
  "Alt-Shift-ArrowUp": moveBlock(-1),
  "Alt-Shift-ArrowDown": moveBlock(1),
  "Mod-Enter": insertBlock(pageBreak),
  "Shift-Enter": lineBreak,
  "Shift-Tab": tab(-1),
  Enter: chainCommands(newlineInCode, splitListItem(N.list_item), enter, liftItem(), createParagraphNear, splitBlock),
  Backspace: chainCommands(deleteSelection, captionBack, backspace, joinBackward, selectNodeBackward),
  Delete: chainCommands(deleteSelection, del, joinForward, selectNodeForward),
};

/** Enter on an empty item ends the list. */
function liftItem(): Command {
  return (state, dispatch) => (state.selection.$from.depth >= 4 && !state.selection.$from.parent.content.size ? liftListItem(N.list_item)(state, dispatch) : state.selection.$from.depth === 2 ? false : liftEmptyBlock(state, dispatch));
}
