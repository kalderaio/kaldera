/** The document as the editor holds it, and the way from and to a report's blocks. */
import { Fragment, Schema, type Mark, type Node as PMNode } from "prosemirror-model";
import type { Block, BlockType, Fill, ReportDocument } from "../api/schemas";
import { readLine, readText, writeLine, writeText, type Align, type Inline, type Para } from "../document/marks";

const align = { align: { default: null as Align | null } };
const block = { id: { default: "" }, ...align };
const alignStyle = (a: Align | null) => (a ? { style: `text-align: ${a}` } : {});
const alignOf = (el: HTMLElement): { align: Align | null } => ({ align: (["center", "right", "justify"] as const).find((a) => a === el.style.textAlign) ?? null });
const headingClass = (level: string) => `doc-h ${level === "title" ? "doc-title" : level === "sub" ? "doc-sub" : ""}`.trim();

export const schema = new Schema({
  nodes: {
    doc: { content: "block+" },
    prose: {
      group: "block",
      content: "(paragraph | bullet_list | ordered_list)+",
      attrs: { id: { default: "" }, fill: { default: "standard" as Fill }, hint: { default: "" }, confirmed: { default: false } },
      parseDOM: [{ tag: "div[data-prose]", getAttrs: (el) => ({ id: el.dataset.id ?? "", fill: el.dataset.fill ?? "standard", hint: el.dataset.hintText ?? "" }) }],
      toDOM: (n) => ["div", { class: "doc-prose", "data-prose": "", "data-id": n.attrs.id, "data-fill": n.attrs.fill, "data-hint-text": n.attrs.hint }, 0],
    },
    paragraph: {
      content: "inline*",
      attrs: align,
      parseDOM: [{ tag: "p", getAttrs: alignOf }],
      toDOM: (n) => ["p", alignStyle(n.attrs.align), 0],
    },
    bullet_list: { content: "list_item+", parseDOM: [{ tag: "ul" }], toDOM: () => ["ul", 0] },
    ordered_list: {
      content: "list_item+",
      attrs: { order: { default: 1 } },
      parseDOM: [{ tag: "ol", getAttrs: (el) => ({ order: Number(el.getAttribute("start") ?? 1) || 1 }) }],
      toDOM: (n) => ["ol", n.attrs.order === 1 ? {} : { start: n.attrs.order }, 0],
    },
    list_item: { content: "paragraph", defining: true, parseDOM: [{ tag: "li" }], toDOM: () => ["li", 0] },
    heading: {
      group: "block",
      content: "inline*",
      defining: true,
      attrs: { ...block, level: { default: "section" } },
      parseDOM: [
        { tag: "h1", getAttrs: (el) => ({ ...alignOf(el), id: el.dataset.id ?? "", level: "title" }) },
        { tag: "h2", getAttrs: (el) => ({ ...alignOf(el), id: el.dataset.id ?? "", level: el.dataset.level ?? "section" }) },
        { tag: "h3", getAttrs: (el) => ({ ...alignOf(el), id: el.dataset.id ?? "", level: "sub" }) },
        { tag: "h4", attrs: { level: "sub" } },
      ],
      toDOM: (n) => [n.attrs.level === "sub" ? "h3" : "h2", { class: headingClass(n.attrs.level), "data-id": n.attrs.id, "data-level": n.attrs.level, ...alignStyle(n.attrs.align) }, 0],
    },
    letterhead: {
      group: "block",
      content: "letterline+",
      isolating: true,
      attrs: { id: { default: "" }, logo: { default: "" } },
      toDOM: () => ["div", { class: "doc-letterhead" }, 0],
    },
    letterline: { content: "inline*", toDOM: () => ["div", 0] },
    figure: {
      group: "block",
      content: "caption",
      isolating: true,
      draggable: false,
      attrs: { id: { default: "" }, kind: { default: "table" }, show: { default: "" }, days: { default: 0 }, lines: { default: [] as string[] }, picture: { default: "" }, width: { default: 0 } },
      parseDOM: [{ tag: "figure[data-figure]", getAttrs: (el) => JSON.parse(el.dataset.figure!) as Record<string, unknown> }],
      toDOM: (n) => ["figure", { "data-figure": JSON.stringify(n.attrs) }, 0],
    },
    caption: { content: "inline*", parseDOM: [{ tag: "figcaption" }], toDOM: () => ["figcaption", 0] },
    signature: {
      group: "block",
      content: "inline*",
      defining: true,
      attrs: block,
      parseDOM: [{ tag: "div[data-signature]", getAttrs: (el) => ({ id: el.dataset.id ?? "" }) }],
      toDOM: (n) => ["div", { class: "doc-signature", "data-signature": "", "data-id": n.attrs.id }, 0],
    },
    page_break: {
      group: "block",
      attrs: { id: { default: "" }, label: { default: "" } },
      parseDOM: [{ tag: "hr" }],
      toDOM: (n) => ["hr", { class: "doc-break", "data-id": n.attrs.id }],
    },
    text: { group: "inline" },
    value: {
      group: "inline",
      inline: true,
      atom: true,
      attrs: { code: {} },
      parseDOM: [{ tag: "span[data-code]", getAttrs: (el) => ({ code: el.dataset.code }) }],
      toDOM: (n) => ["span", { "data-code": n.attrs.code }, `{${n.attrs.code}}`],
      leafText: (n) => `{${n.attrs.code}}`,
    },
    hard_break: { group: "inline", inline: true, selectable: false, parseDOM: [{ tag: "br" }], toDOM: () => ["br"], leafText: () => "\n" },
  },
  marks: {
    b: { parseDOM: [{ tag: "strong" }, { tag: "b", getAttrs: (el) => (el.style.fontWeight === "normal" ? false : null) }, { style: "font-weight", getAttrs: (v) => (/^(bold(er)?|[6-9]\d{2})$/.test(v) ? null : false) }], toDOM: () => ["strong", 0] },
    i: { parseDOM: [{ tag: "em" }, { tag: "i" }, { style: "font-style=italic" }], toDOM: () => ["em", 0] },
    u: { parseDOM: [{ tag: "u" }, { style: "text-decoration=underline" }], toDOM: () => ["u", 0] },
  },
});

export type Mode = "report" | "template";
export type Level = "title" | "section" | "sub";

const N = schema.nodes;

function inlineNodes(body: Inline[]): PMNode[] {
  return body.flatMap((x) => {
    const marks: Mark[] = (["b", "i", "u"] as const).filter((k) => x[k]).map((k) => schema.mark(k));
    if ("text" in x) return x.text ? [schema.text(x.text, marks)] : [];
    return ["code" in x ? N.value.create({ code: x.code }, null, marks) : N.hard_break.create(null, null, marks)];
  });
}

function inlineOf(node: PMNode): Inline[] {
  const out: Inline[] = [];
  node.forEach((c) => {
    const style = Object.fromEntries(c.marks.map((m) => [m.type.name, true]));
    if (c.isText) out.push({ text: c.text!, ...style });
    else if (c.type === N.value) out.push({ code: c.attrs.code as string, ...style });
    else out.push({ br: true, ...style });
  });
  return out;
}

export function proseContent(text: string): PMNode[] {
  const nodes = readText(text).map((p) => {
    if (p.kind === "p") return N.paragraph.create({ align: p.align ?? null }, inlineNodes(p.body));
    const items = p.items.map((i) => N.list_item.create(null, N.paragraph.create(null, inlineNodes(i))));
    return p.kind === "ul" ? N.bullet_list.create(null, items) : N.ordered_list.create({ order: p.start ?? 1 }, items);
  });
  return nodes.length ? nodes : [N.paragraph.create()];
}

export function proseText(node: PMNode): string {
  const paras: Para[] = [];
  node.forEach((c) => {
    if (c.type === N.paragraph) paras.push({ kind: "p", ...(c.attrs.align ? { align: c.attrs.align as Align } : {}), body: inlineOf(c) });
    else {
      const items: Inline[][] = [];
      c.forEach((li) => items.push(inlineOf(li.firstChild!)));
      paras.push(c.type === N.bullet_list ? { kind: "ul", items } : { kind: "ol", start: c.attrs.order as number, items });
    }
  });
  return writeText(paras);
}

const lines = (node: PMNode) => {
  const out: string[] = [];
  node.forEach((c) => out.push(writeLine(null, inlineOf(c)).replaceAll("\n", " ")));
  return out;
};

export function toNode(b: Block, letterhead: ReportDocument["letterhead"], mode: Mode): PMNode {
  const line = readLine(b.text);
  switch (b.type) {
    case "letterhead":
      return N.letterhead.create({ id: b.id, logo: letterhead.logo }, (letterhead.lines.length ? letterhead.lines : [""]).map((l) => N.letterline.create(null, inlineNodes(readLine(l).body))));
    case "heading":
      return N.heading.create({ id: b.id, level: b.show || "section", align: line.align ?? null }, inlineNodes(line.body));
    case "text": {
      const fill = b.fill ?? "standard";
      // In a template, what is typed in a text written each time is the instruction for whoever writes it.
      const body = mode === "template" && fill === "write" ? (b.hint ?? "").split("\n").map((l) => N.paragraph.create(null, l ? schema.text(l) : null)) : proseContent(b.text);
      return N.prose.create({ id: b.id, fill, hint: b.hint ?? "", confirmed: b.confirmed ?? false }, body);
    }
    case "signature":
      return N.signature.create({ id: b.id, align: line.align ?? null }, inlineNodes(line.body));
    case "page_break":
      return N.page_break.create({ id: b.id });
    default:
      return N.figure.create({ id: b.id, kind: b.type, show: b.show ?? "", days: b.days ?? 0, lines: b.lines ?? [], picture: b.picture ?? "", width: b.width ?? 0 }, N.caption.create(null, inlineNodes(line.body)));
  }
}

export const toDoc = (blocks: Block[], letterhead: ReportDocument["letterhead"], mode: Mode): PMNode => {
  const nodes = blocks.filter((b) => !b.skipped).map((b) => toNode(b, letterhead, mode));
  return N.doc.create(null, nodes.length ? nodes : [N.prose.create({ id: newId() }, N.paragraph.create())]);
};

export const newId = () => `b-${Array.from(crypto.getRandomValues(new Uint8Array(5)), (x) => x.toString(36).padStart(2, "0")).join("")}`;

function toBlock(n: PMNode, mode: Mode): Block | null {
  const a = n.attrs;
  const id = a.id as string;
  switch (n.type) {
    case N.letterhead: return { id, type: "letterhead", text: "" };
    case N.page_break: return { id, type: "page_break", text: "" };
    case N.heading: {
      const text = writeLine(a.align as Align | null, inlineOf(n));
      return text.trim() ? { id, type: "heading", text, ...(a.level === "section" ? {} : { show: a.level as string }) } : null;
    }
    case N.signature: {
      const text = writeLine(a.align as Align | null, inlineOf(n));
      return text.trim() ? { id, type: "signature", text } : null;
    }
    case N.prose: {
      const fill = a.fill as Fill;
      if (mode === "template" && fill === "write") return { id, type: "text", text: "", fill, hint: n.textBetween(0, n.content.size, "\n").trim().slice(0, 500) };
      const text = proseText(n);
      if (!text && fill !== "write") return null;
      return { id, type: "text", text, fill, ...(a.hint ? { hint: a.hint as string } : {}), ...(a.confirmed ? { confirmed: true } : {}) };
    }
    default: {
      const type = a.kind as BlockType;
      const text = writeLine(null, inlineOf(n.firstChild!));
      if (type === "picture") return { id, type, text, ...(a.picture && mode === "report" ? { picture: a.picture as string } : {}), ...(a.width ? { width: a.width as number } : {}) };
      return { id, type, text, show: a.show as string, ...(a.days ? { days: a.days as number } : {}), ...((a.lines as string[]).length ? { lines: a.lines as string[] } : {}) };
    }
  }
}

/** The document's blocks from top to bottom. Empty paragraphs and headings are not kept. */
export function toBlocks(doc: PMNode, mode: Mode): Block[] {
  const out: Block[] = [];
  doc.forEach((n) => {
    const b = toBlock(n, mode);
    if (b) out.push(b);
  });
  return out;
}

export function letterheadOf(doc: PMNode): ReportDocument["letterhead"] | null {
  let out: ReportDocument["letterhead"] | null = null;
  doc.forEach((n) => {
    if (n.type === N.letterhead) out ??= { logo: n.attrs.logo as string, lines: lines(n).slice(0, 8) };
  });
  return out;
}

export const emptyParagraph = () => N.paragraph.create();
export const contentOf = (nodes: PMNode[]) => Fragment.fromArray(nodes);
