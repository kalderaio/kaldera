/** What keeps the document sound while it is written: ids, confirmations, hints, and where the pages end. */
import { ellipsis, InputRule, inputRules, wrappingInputRule } from "prosemirror-inputrules";
import type { Node as PMNode } from "prosemirror-model";
import { Plugin, PluginKey, type Command, type EditorState } from "prosemirror-state";
import { Decoration, DecorationSet, type EditorView } from "prosemirror-view";
import type { BlockType } from "../api/schemas";
import { setStyle } from "./commands";
import { newId, schema, type Mode } from "./schema";

const N = schema.nodes;
const typeOf = (n: PMNode): BlockType => (n.type === N.prose ? "text" : n.type === N.figure ? (n.attrs.kind as BlockType) : (n.type.name as BlockType));

/** Every block has an id of its own. A block that turns into another kind is a new one, and one whose words change must be confirmed again. */
export const identity = (mode: Mode, known: () => Map<string, BlockType>) =>
  new Plugin({
    appendTransaction(trs, old, state) {
      if (!trs.some((tr) => tr.docChanged)) return null;
      const before = new Map<string, PMNode>();
      old.doc.forEach((n) => before.set(n.attrs.id as string, n));
      const seen = new Set<string>();
      const tr = state.tr;
      state.doc.forEach((n, pos) => {
        const id = n.attrs.id as string;
        const kind = known().get(id);
        if (!id || seen.has(id) || (kind && kind !== typeOf(n))) {
          const reset = n.type === N.prose && mode === "report" ? { fill: "standard", hint: "", confirmed: false } : {};
          tr.setNodeMarkup(pos, null, { ...n.attrs, ...reset, id: newId() });
          return;
        }
        seen.add(id);
        const was = before.get(id);
        if (n.type === N.prose && n.attrs.confirmed && was?.type === N.prose && was.attrs.confirmed && !was.content.eq(n.content)) tr.setNodeMarkup(pos, null, { ...n.attrs, confirmed: false });
      });
      return tr.docChanged ? tr : null;
    },
  });

export type Words = { write: string; caption: string; heading: string; slash: string; signature: string };

/** Who signed, under the signature of a signed report. */
export const signedLine = (text: () => string) =>
  new Plugin({
    props: {
      decorations(state) {
        const out: Decoration[] = [];
        const line = text();
        if (line) state.doc.forEach((n, pos) => {
          if (n.type === N.signature) out.push(Decoration.widget(pos + n.nodeSize - 1, () => Object.assign(document.createElement("p"), { textContent: line, className: "mt-1 text-[0.8em]" }), { side: 1, key: line }));
        });
        return DecorationSet.create(state.doc, out);
      },
    },
  });

/** The hints in empty places, and the bar beside what someone must write or confirm. */
export const hints = (mode: Mode, words: () => Words, editable: () => boolean) =>
  new Plugin({
    props: {
      decorations(state) {
        const w = words();
        const out: Decoration[] = [];
        const at = state.selection.$from.depth ? state.selection.$from.before(1) : state.selection.from;
        const empty = (pos: number, n: PMNode, hint: string) => out.push(Decoration.node(pos, pos + n.nodeSize, { "data-empty": "", "data-hint": hint }));
        state.doc.forEach((n, pos) => {
          const near = at === pos;
          if (n.type === N.heading && !n.content.size) empty(pos, n, w.heading);
          else if (n.type === N.signature && !n.content.size) empty(pos, n, w.signature);
          else if (n.type === N.figure) {
            if (near) out.push(Decoration.node(pos, pos + n.nodeSize, { class: "doc-near" }));
            if (!n.firstChild!.content.size) empty(pos + 1, n.firstChild!, w.caption);
          } else if (n.type === N.prose) {
            const { fill, confirmed, hint } = n.attrs as { fill: string; confirmed: boolean; hint: string };
            const blank = n.childCount === 1 && n.firstChild!.isTextblock && !n.firstChild!.content.size;
            if (fill !== "standard" && editable()) {
              const done = mode === "report" && (fill === "confirm" ? confirmed : !blank);
              if (!(done && fill === "write")) out.push(Decoration.node(pos, pos + n.nodeSize, { class: `doc-asks${done ? " doc-asks-done" : ""}${mode === "template" && fill === "write" ? " doc-written" : ""}` }));
            }
            if (blank) {
              const hintText = fill === "write" ? (mode === "report" && hint) || w.write : near ? w.slash : "";
              if (hintText) empty(pos + 1, n.firstChild!, hintText);
            }
          }
        });
        return DecorationSet.create(state.doc, out);
      },
    },
  });

const markRule = (re: RegExp, mark: "b" | "i") =>
  new InputRule(re, (state, m, from, to) => {
    const lead = m[1]!.length;
    const text = m[2]!;
    return state.tr.delete(from + lead, to).insertText(text, from + lead).addMark(from + lead, from + lead + text.length, schema.mark(mark)).removeStoredMark(schema.marks[mark]);
  });
const asCommand = (c: Command) => (state: EditorState, from: number, to: number) => {
  let out = null as EditorState["tr"] | null;
  const tr = state.tr.delete(from, to);
  c(state.apply(tr), (t2) => {
    for (const s of t2.steps) tr.step(s);
    out = tr.setSelection(state.selection.constructor === t2.selection.constructor ? (t2.selection.constructor as unknown as { create: (d: PMNode, p: number) => typeof t2.selection }).create(tr.doc, t2.selection.head) : tr.selection);
  });
  return out;
};

/** Typing "- ", "1. " or "# " at a line's start makes a list or a heading, and **stars** make bold. */
export const typing = () =>
  inputRules({
    rules: [
      ellipsis,
      wrappingInputRule(/^\s*[-*]\s$/, N.bullet_list),
      wrappingInputRule(/^(\d{1,3})\.\s$/, N.ordered_list, (m) => ({ order: Number(m[1]) }), (m, n) => n.childCount + (n.attrs.order as number) === Number(m[1])),
      new InputRule(/^(#{1,3})\s$/, (state, m, from, to) => (state.selection.$from.depth === 2 ? asCommand(setStyle((["title", "section", "sub"] as const)[m[1]!.length - 1]!))(state, from, to) : null)),
      markRule(/(^|\s)\*\*([^\s*](?:[^*]*[^\s*])?)\*\*$/, "b"),
      markRule(/(^|\s)\*([^\s*](?:[^*]*[^\s*])?)\*$/, "i"),
    ],
  });

export const MM = 96 / 25.4;
export const PAGE = { width: 210 * MM, height: 297 * MM, top: 18 * MM, side: 20 * MM, bottom: 20 * MM, gap: 20 };
export type Unit = { pos: number; top: number; bottom: number; keep?: boolean; breakAfter?: boolean };

/** How far each unit moves down so that none is cut by a page's end, and how many pages there are. The browser's print follows the same rules. */
export function paginate(units: Unit[]): { pushes: Map<number, number>; pages: number } {
  const H = PAGE.height - PAGE.top - PAGE.bottom;
  const stride = PAGE.height + PAGE.gap;
  const pushes = new Map<number, number>();
  let shift = 0;
  let page = 0;
  let forced = false;
  for (let i = 0; i < units.length; i++) {
    const u = units[i]!;
    // A heading stays with what follows it.
    let last = i;
    while (units[last]!.keep && units[last + 1] && !units[last + 1]!.breakAfter) last++;
    let end = units[last]!.bottom;
    if (end - u.top > H) end = u.bottom;
    const top = page * stride;
    if (forced || (end + shift > top + H + 0.5 && u.top + shift > top + 0.5 && !u.breakAfter)) {
      page++;
      const push = page * stride - (u.top + shift);
      pushes.set(u.pos, push);
      shift += push;
      forced = false;
    }
    while (u.bottom + shift > page * stride + H + stride) page++;
    if (u.breakAfter) forced = true;
  }
  return { pushes, pages: page + 1 };
}

const pagesKey = new PluginKey<DecorationSet>("pages");

function measure(view: EditorView, zoom: number): Unit[] {
  const origin = view.dom.getBoundingClientRect().top;
  const units: Unit[] = [];
  let pushed = 0;
  const add = (dom: Node | null, pos: number, target: Node | null, more: Partial<Unit> = {}) => {
    if (!(dom instanceof HTMLElement) || !(target instanceof HTMLElement)) return;
    const own = parseFloat(target.dataset.push ?? "0");
    const r = dom.getBoundingClientRect();
    const top = (r.top - origin) / zoom + (dom === target ? own : 0);
    pushed += own;
    units.push({ pos, top: top - pushed, bottom: (r.bottom - origin) / zoom - pushed, ...more });
  };
  view.state.doc.forEach((n, pos) => {
    const dom = view.nodeDOM(pos);
    if (n.type !== N.prose) return add(dom, pos, dom, { keep: n.type === N.heading || n.type === N.letterhead, breakAfter: n.type === N.page_break });
    n.forEach((c, off, i) => {
      const cpos = pos + 1 + off;
      const lead = i === 0 ? pos : cpos;
      if (c.isTextblock) return add(view.nodeDOM(cpos), lead, view.nodeDOM(lead));
      c.forEach((_, o, k) => add(view.nodeDOM(cpos + 1 + o), k === 0 ? lead : cpos + 1 + o, view.nodeDOM(k === 0 ? lead : cpos + 1 + o)));
    });
  });
  return units;
}

/** Lays the page breaks. `paged` off: one long page, for small screens. */
export const pagination = (opts: { zoom: () => number; paged: () => boolean; onPages: (n: number) => void }) =>
  new Plugin<DecorationSet>({
    key: pagesKey,
    state: {
      init: () => DecorationSet.empty,
      apply(tr, set, _old, state) {
        const m = tr.getMeta(pagesKey) as Map<number, number> | undefined;
        if (!m) return set.map(tr.mapping, tr.doc);
        return DecorationSet.create(state.doc, [...m].map(([pos, px]) => {
          const n = state.doc.nodeAt(pos)!;
          return Decoration.node(pos, pos + n.nodeSize, { "data-push": px.toFixed(2), style: `border-top: ${px.toFixed(2)}px solid transparent` }, { px });
        }));
      },
    },
    props: { decorations: (s) => pagesKey.getState(s) },
    view(view) {
      let frame = 0;
      let laid = "";
      const lay = () => {
        frame = 0;
        if (view.isDestroyed || view.composing || !view.dom.offsetParent) return;
        const { pushes, pages } = opts.paged() ? paginate(measure(view, opts.zoom())) : { pushes: new Map<number, number>(), pages: 1 };
        opts.onPages(pages);
        const next = [...pushes].map(([p, v]) => `${p}:${v.toFixed(1)}`).join();
        const now = pagesKey.getState(view.state)!.find().map((d) => `${d.from}:${(d.spec as { px: number }).px.toFixed(1)}`).join();
        if (next === now || (next === laid && now === laid)) return;
        laid = next;
        view.dispatch(view.state.tr.setMeta(pagesKey, pushes).setMeta("addToHistory", false));
      };
      const ask = () => {
        frame ||= requestAnimationFrame(lay);
      };
      const watch = typeof ResizeObserver === "function" ? new ResizeObserver(ask) : null;
      watch?.observe(view.dom);
      ask();
      return {
        update: ask,
        destroy() {
          cancelAnimationFrame(frame);
          watch?.disconnect();
        },
      };
    },
  });

export type Suggest = { kind: "block" | "value"; query: string; from: number; to: number };

/** "/" at a paragraph's start or after a space asks for a block; "{" or "@" for a value. */
export function suggestAt(state: EditorState): Suggest | null {
  const { $from, empty } = state.selection;
  if (!empty || !$from.parent.isTextblock) return null;
  const before = $from.parent.textBetween(0, $from.parentOffset, undefined, "\ufffc");
  const value = /(?:\{|(?:^|\s)(@))([^{}@\n\ufffc]{0,30})$/.exec(before);
  if (value && !/\s{2}|\s$/.test(value[2]!)) return { kind: "value", query: value[2]!, from: $from.pos - value[2]!.length - 1, to: $from.pos };
  const slash = $from.depth === 2 ? /(?:^|\s)\/([^\s/]{0,20})$/.exec(before) : null;
  return slash ? { kind: "block", query: slash[1]!, from: $from.pos - slash[1]!.length - 1, to: $from.pos } : null;
}
