/** The editor itself: the page a person types on, with React drawing its tables, charts and pictures. */
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { baseKeymap } from "prosemirror-commands";
import { dropCursor } from "prosemirror-dropcursor";
import { gapCursor } from "prosemirror-gapcursor";
import { history } from "prosemirror-history";
import { keymap } from "prosemirror-keymap";
import type { Node as PMNode } from "prosemirror-model";
import { EditorState, NodeSelection, TextSelection, type Command } from "prosemirror-state";
import { EditorView, type NodeView } from "prosemirror-view";
import type { Block, BlockType, Report, ReportDocument } from "../api/schemas";
import { Img } from "../document/Picture";
import { Media } from "../document/Paper";
import { docDate, WORDS } from "../document/words";
import { useOT, type OT } from "../text";
import { figure, insertBlock, keys, setAttrs } from "./commands";
import { valueName } from "./names";
import { hints, identity, pagination, signedLine, suggestAt, typing, type Suggest } from "./plugins";
import { letterheadOf, schema, toBlocks, toDoc, type Mode } from "./schema";
import { EmptyPicture, Resizer } from "./PictureTools";

export type DocData = { doc: ReportDocument; report: Report };

export type Editor = {
  view: EditorView | null;
  state: EditorState | null;
  mode: Mode;
  editable: boolean;
  pages: number;
  suggest: Suggest | null;
  /** Runs a command and gives the page its focus back. */
  run: (c: Command) => boolean;
  mount: (el: HTMLDivElement | null) => void;
  portals: ReactNode;
  /** Set by the suggestion list, to take the arrows and Enter while it is open. */
  suggestKeys: { current: ((e: KeyboardEvent) => boolean) | null };
  dismissSuggest: () => void;
  goTo: (id: string) => void;
};

/** A pasted table comes in as one line per row: a document's own tables are filled from the data. */
function tableRows(html: string): string {
  if (!/<t[dh]/i.test(html)) return html;
  const page = new DOMParser().parseFromString(html, "text/html");
  for (const table of page.querySelectorAll("table")) {
    const rows = [...table.rows].map((r) => Object.assign(page.createElement("p"), { textContent: [...r.cells].map((c) => c.textContent?.trim()).join(" | ") }));
    table.replaceWith(...rows);
  }
  return page.body.innerHTML;
}

type Slot = { key: string; dom: HTMLElement; node: PMNode; pos: () => number | undefined };

let slots = 0;

export function useEditor({ mode, editable, data, known, zoom, paged, onChange, onFiles }: {
  mode: Mode;
  editable: boolean;
  data: DocData;
  /** The ids that already stand for a kind of block. */
  known: Block[];
  zoom: number;
  paged: boolean;
  onChange: (blocks: Block[], letterhead: ReportDocument["letterhead"] | null) => void;
  onFiles: (files: File[], put: (picture: string) => void) => void;
}): Editor {
  const t = useOT();
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  const [view, setView] = useState<EditorView | null>(null);
  const [state, setState] = useState<EditorState | null>(null);
  const [media, setMedia] = useState<ReadonlyMap<string, Slot>>(new Map());
  const [pages, setPages] = useState(1);
  const [dismissed, setDismissed] = useState(-1);
  const suggestKeys = useRef<((e: KeyboardEvent) => boolean) | null>(null);
  const now = useRef({ data, zoom, paged, onChange, onFiles, t, editable, known });
  now.current = { data, zoom, paged, onChange, onFiles, t, editable, known };
  const chips = useRef(new Set<() => void>());

  useEffect(() => {
    if (!host) return;
    const slot = (s: Slot | null, key: string) =>
      setMedia((m) => {
        const next = new Map(m);
        if (s) next.set(key, s);
        else next.delete(key);
        return next;
      });
    const withSlot = (node: PMNode, dom: HTMLElement, box: HTMLElement, contentDOM: HTMLElement, pos: () => number | undefined): NodeView => {
      const key = `s${++slots}`;
      box.contentEditable = "false";
      queueMicrotask(() => slot({ key, dom: box, node, pos }, key));
      return {
        dom,
        contentDOM,
        update(n) {
          if (n.type !== node.type) return false;
          if (n.attrs !== node.attrs) queueMicrotask(() => slot({ key, dom: box, node: n, pos }, key));
          node = n;
          return true;
        },
        stopEvent: (e) => e.target instanceof Element && box.contains(e.target) && !!e.target.closest("button, input, [data-resize]"),
        ignoreMutation: (m) => box.contains(m.target) || (m.type === "attributes" && m.target === dom),
        destroy: () => queueMicrotask(() => slot(null, key)),
      };
    };
    const el = (tag: string, className = "") => Object.assign(document.createElement(tag), { className });
    const data0 = now.current.data;
    const view = new EditorView({ mount: host }, {
      state: EditorState.create({
        doc: toDoc(data0.doc.blocks, data0.doc.letterhead, mode),
        plugins: [
          typing(),
          keymap(keys),
          keymap(baseKeymap),
          history(),
          dropCursor({ color: "#3b5bdb", width: 3 }),
          gapCursor(),
          identity(mode, () => new Map<string, BlockType>(now.current.known.map((b) => [b.id, b.type]))),
          hints(mode, () => {
            const { t } = now.current;
            return { write: t("hintWrite"), caption: t("hintCaption"), heading: t("hintHeading"), slash: t("hintSlash"), signature: t("hintSignature") };
          }, () => now.current.editable),
          signedLine(() => {
            const { doc, report: r } = now.current.data;
            return r.signed_by && r.signed_at ? WORDS[doc.language].signed(r.signed_by, docDate(r.signed_at, doc.language, r.timezone)) : "";
          }),
          pagination({ zoom: () => now.current.zoom, paged: () => now.current.paged, onPages: setPages }),
        ],
      }),
      editable: () => now.current.editable,
      attributes: () => ({
        class: `doc-paper doc-editor${now.current.editable ? "" : " doc-static"}`,
        lang: data0.doc.language,
        ...(now.current.editable ? { role: "textbox", "aria-multiline": "true", spellcheck: "true" } : { role: "document" }),
        "aria-label": now.current.t(now.current.editable ? "editorLabel" : "documentLabel"),
      }),
      dispatchTransaction(tr) {
        const next = view.state.apply(tr);
        view.updateState(next);
        setState(next);
        if (tr.docChanged) now.current.onChange(toBlocks(next.doc, mode), letterheadOf(next.doc));
      },
      handleKeyDown: (_, e) => suggestKeys.current?.(e) ?? false,
      transformPastedHTML: tableRows,
      handlePaste: (v, e) => files(v, [...(e.clipboardData?.files ?? [])]),
      handleDrop(v, e) {
        const list = [...((e as DragEvent).dataTransfer?.files ?? [])];
        const at = list.length ? v.posAtCoords({ left: e.clientX, top: e.clientY }) : null;
        if (at) v.dispatch(v.state.tr.setSelection(TextSelection.near(v.state.doc.resolve(at.pos))));
        return files(v, list);
      },
      nodeViews: {
        letterhead(node, _v, pos) {
          const dom = el("div", "doc-letterhead");
          const box = el("div", "shrink-0");
          const lines = el("div", "doc-letterhead-lines");
          if (mode === "report") dom.contentEditable = "false";
          dom.append(box, lines);
          return withSlot(node, dom, box, lines, pos);
        },
        figure(node, v, pos) {
          const dom = el("figure");
          const box = el("div", "doc-media");
          const caption = el("div");
          dom.append(box, caption);
          box.addEventListener("mousedown", (e) => {
            const at = pos();
            if (at === undefined || !now.current.editable || (e.target as Element).closest("button, input, [data-resize]")) return;
            e.preventDefault();
            v.focus();
            v.dispatch(v.state.tr.setSelection(NodeSelection.create(v.state.doc, at)));
          });
          return withSlot(node, dom, box, caption, pos);
        },
        page_break(node) {
          const dom = el("div", "doc-break");
          dom.dataset.label = now.current.t("block_page_break");
          dom.dataset.id = node.attrs.id as string;
          return { dom };
        },
        value(node) {
          const dom = el("span", "doc-value");
          const code = node.attrs.code as string;
          dom.dataset.code = code;
          const draw = () => {
            const { doc } = now.current.data;
            const v = Object.hasOwn(doc.values, code) ? doc.values[code]! : undefined;
            dom.textContent = v ?? `{${code}}`;
            dom.toggleAttribute("data-missing", v === undefined);
            if (now.current.editable) dom.title = valueName(now.current.t, code, doc);
          };
          draw();
          chips.current.add(draw);
          return { dom, destroy: () => void chips.current.delete(draw), ignoreMutation: () => true };
        },
      },
    });
    const files = (v: EditorView, list: File[]) => {
      const pictures = list.filter((f) => f.type.startsWith("image/"));
      if (!pictures.length || !now.current.editable || mode !== "report") return pictures.length > 0;
      now.current.onFiles(pictures, (picture) => insertBlock(figure({ kind: "picture", picture }))(v.state, v.dispatch));
      return true;
    };
    let first = -1;
    view.state.doc.forEach((n, pos) => {
      if (first < 0 && n.type === schema.nodes.prose) first = pos;
    });
    if (first >= 0) view.updateState(view.state.apply(view.state.tr.setSelection(TextSelection.near(view.state.doc.resolve(first + 1)))));
    setView(view);
    setState(view.state);
    return () => {
      view.destroy();
      setView(null);
      setState(null);
    };
  }, [host, mode]);

  useEffect(() => {
    for (const draw of chips.current) draw();
  }, [data.doc.values, data.doc.type_names, t]);
  useEffect(() => {
    if (view && !view.isDestroyed) view.setProps({ editable: () => now.current.editable });
  }, [view, editable, zoom, paged]);

  const run = useCallback((c: Command) => {
    if (!view) return false;
    const done = c(view.state, view.dispatch, view);
    view.focus();
    return done;
  }, [view]);
  const goTo = useCallback((id: string) => {
    if (!view) return;
    let at = -1;
    view.state.doc.forEach((n, pos) => {
      if (n.attrs.id === id) at = pos;
    });
    if (at < 0) return;
    const n = view.state.doc.nodeAt(at)!;
    if (now.current.editable) view.dispatch(view.state.tr.setSelection(n.type === schema.nodes.figure || n.isAtom ? NodeSelection.create(view.state.doc, at) : TextSelection.near(view.state.doc.resolve(at + 1))));
    (view.nodeDOM(at) as HTMLElement | null)?.scrollIntoView?.({ block: "center", behavior: "smooth" });
    view.focus();
  }, [view]);

  const asked = editable && state ? suggestAt(state) : null;
  const portals = [...media.values()].map((s) => createPortal(<Slotted slot={s} data={data} mode={mode} editable={editable} view={view} t={t} />, s.dom, s.key));
  return { view, state, mode, editable, pages, suggest: asked && asked.from !== dismissed ? asked : null, run, mount: setHost, portals, suggestKeys, dismissSuggest: () => setDismissed(asked?.from ?? -1), goTo };
}

function Slotted({ slot, data, mode, editable, view, t }: { slot: Slot; data: DocData; mode: Mode; editable: boolean; view: EditorView | null; t: OT }) {
  const a = slot.node.attrs;
  const set = (attrs: Record<string, unknown>) => {
    const pos = slot.pos();
    if (view && pos !== undefined) setAttrs(pos, attrs)(view.state, view.dispatch);
  };
  if (slot.node.type === schema.nodes.letterhead) return a.logo ? <Img id={a.logo as string} alt={WORDS[data.doc.language].logo} /> : null;
  const block: Block = { id: a.id as string, type: a.kind as BlockType, text: slot.node.textContent, show: a.show as string, days: a.days as number, lines: a.lines as string[], picture: a.picture as string, width: a.width as number };
  if (block.type === "picture" && !block.picture && editable) return <EmptyPicture template={mode === "template"} label={t("choosePicture")} note={t("pictureInReport")} onPicture={(picture) => set({ picture })} />;
  const media = <Media block={block} doc={data.doc} report={data.report} />;
  return block.type === "picture" && editable ? <Resizer label={t("resizePicture")} width={block.width ?? 0} onWidth={(width) => set({ width })}>{media}</Resizer> : media;
}
