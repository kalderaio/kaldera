/**
 * Markdown to blocks of plain text, extending the help centre's runbook parser (same block model) with what the
 * guides use: nested lists, heading anchors, aligned tables, callouts, rules and indented code. No HTML in the
 * source is ever interpreted: inline text is rendered as text by Markdown.tsx.
 */
import { slug } from "../content/links";

export type ListItem = { text: string; task: boolean | null; children: Block[] };
export type Callout = "note" | "tip" | "important" | "warning" | "caution";

export type Block =
  | { kind: "heading"; level: number; text: string; id: string }
  | { kind: "paragraph"; text: string }
  | { kind: "list"; ordered: boolean; start: number; items: ListItem[] }
  | { kind: "code"; lang: string; text: string }
  | { kind: "table"; n: number; header: string[]; align: ("left" | "center" | "right" | null)[]; rows: string[][] }
  | { kind: "quote"; callout: Callout | null; blocks: Block[] }
  | { kind: "rule" };

const ITEM = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;
const FENCE = /^(\s{0,3})(```+|~~~+)\s*([^\s`]*)/;
const RULE = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/;
const HEADING = /^\s{0,3}(#{1,6})\s+(.*?)(\s+#+)?\s*$/;
const TABLE_SEP = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;
const CALLOUT = /^(?:\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*|\*\*(Note|Tip|Important|Warning|Caution):?\*\*:?\s*)/i;

const lead = (l: string) => /^\s*/.exec(l)![0].replace(/\t/g, "    ").length;
const blank = (l: string | undefined) => l === undefined || l.trim() === "";
const startsBlock = (l: string) => FENCE.test(l) || HEADING.test(l) || /^\s{0,3}>/.test(l) || RULE.test(l) || ITEM.test(l);

const cells = (line: string) =>
  line
    .trim()
    .replace(/^\||\|$/g, "")
    .split(/(?<!\\)\|/)
    .map((c) => c.trim().replace(/\\\|/g, "|"));

/** Heading anchors and table numbers, counted across one document. */
type Ids = { heading: (text: string) => string; table: () => number };

/** Parses a document. Heading ids are unique within it (a repeated heading gets -1, -2, as on the usual hosts). */
export function parseMarkdown(src: string): Block[] {
  const seen = new Map<string, number>();
  let tables = 0;
  const ids: Ids = {
    heading(text) {
      const base = slug(text);
      const n = seen.get(base) ?? 0;
      seen.set(base, n + 1);
      return n ? `${base}-${n}` : base;
    },
    table: () => ++tables,
  };
  return blocks(src.replace(/\r\n?/g, "\n").split("\n"), ids);
}

function blocks(lines: string[], ids: Ids): Block[] {
  const out: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (blank(line)) {
      i++;
      continue;
    }
    const fence = FENCE.exec(line);
    if (fence) {
      const [, indent = "", marker = "```", lang = ""] = fence;
      const body: string[] = [];
      i++;
      while (i < lines.length && !new RegExp(`^\\s{0,3}${marker[0]}{${marker.length},}\\s*$`).test(lines[i]!)) {
        body.push(lines[i]!.startsWith(indent) ? lines[i]!.slice(indent.length) : lines[i]!.trimStart());
        i++;
      }
      i++;
      out.push({ kind: "code", lang: lang.toLowerCase(), text: body.join("\n") });
      continue;
    }
    if (lead(line) >= 4) {
      const body: string[] = [];
      while (i < lines.length && (lead(lines[i]!) >= 4 || (blank(lines[i]) && lead(lines[i + 1] ?? "") >= 4 && !blank(lines[i + 1])))) {
        body.push(lines[i]!.replace(/^( {4}|\t)/, ""));
        i++;
      }
      out.push({ kind: "code", lang: "", text: body.join("\n") });
      continue;
    }
    const h = HEADING.exec(line);
    if (h) {
      const text = h[2]!.trim();
      out.push({ kind: "heading", level: h[1]!.length, text, id: ids.heading(text) });
      i++;
      continue;
    }
    if (RULE.test(line)) {
      out.push({ kind: "rule" });
      i++;
      continue;
    }
    if (line.includes("|") && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1]!) && lines[i + 1]!.includes("-")) {
      const header = cells(line);
      const align = cells(lines[i + 1]!).map((c) => (c.startsWith(":") && c.endsWith(":") ? "center" : c.endsWith(":") ? "right" : c.startsWith(":") ? "left" : null));
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && !blank(lines[i]) && lines[i]!.includes("|")) rows.push(cells(lines[i++]!));
      out.push({ kind: "table", n: ids.table(), header, align, rows: rows.map((r) => header.map((_, x) => r[x] ?? "")) });
      continue;
    }
    if (/^\s{0,3}>/.test(line)) {
      const q: string[] = [];
      while (i < lines.length && /^\s{0,3}>/.test(lines[i]!)) q.push(lines[i++]!.replace(/^\s{0,3}>\s?/, ""));
      const inner = blocks(q, ids);
      let callout: Callout | null = null;
      const first = inner[0];
      if (first?.kind === "paragraph") {
        const m = CALLOUT.exec(first.text);
        if (m) {
          callout = (m[1] ?? m[2])!.toLowerCase() as Callout;
          first.text = first.text.slice(m[0].length);
          if (!first.text) inner.shift();
        }
      }
      out.push({ kind: "quote", callout, blocks: inner });
      continue;
    }
    if (ITEM.test(line)) {
      const [list, next] = parseList(lines, i, ids);
      out.push(list);
      i = next;
      continue;
    }
    const p: string[] = [];
    while (i < lines.length && !blank(lines[i]) && (p.length === 0 || !startsBlock(lines[i]!))) {
      if (lines[i]!.includes("|") && TABLE_SEP.test(lines[i + 1] ?? "") && lines[i + 1]!.includes("-")) break;
      p.push(lines[i++]!.trim());
    }
    out.push({ kind: "paragraph", text: p.join("\n") });
  }
  return out;
}

function parseList(lines: string[], i: number, ids: Ids): [Block, number] {
  const first = ITEM.exec(lines[i]!)!;
  const indent = lead(lines[i]!);
  const ordered = /\d/.test(first[2]!);
  const items: ListItem[] = [];
  while (i < lines.length) {
    const m = ITEM.exec(lines[i]!);
    if (!m || lead(lines[i]!) !== indent || /\d/.test(m[2]!) !== ordered) break;
    const contentIndent = indent + m[2]!.length + 1;
    const body = [m[3]!];
    i++;
    while (i < lines.length) {
      const l = lines[i]!;
      if (blank(l)) {
        let j = i;
        while (j < lines.length && blank(lines[j])) j++;
        if (j < lines.length && lead(lines[j]!) >= contentIndent) {
          for (; i < j; i++) body.push("");
          continue;
        }
        break;
      }
      const n = lead(l);
      if (n <= indent && (ITEM.test(l) || startsBlock(l) || blank(body[body.length - 1]))) break;
      body.push(n >= contentIndent ? l.slice(contentIndent) : l.trimStart());
      i++;
    }
    const inner = blocks(body, ids);
    const head = inner[0]?.kind === "paragraph" ? (inner.shift() as { text: string }).text : "";
    const task = /^\[( |x|X)\]\s+/.exec(head);
    items.push({ text: task ? head.slice(task[0].length) : head, task: task ? task[1] !== " " : null, children: inner });
  }
  return [{ kind: "list", ordered, start: ordered ? Number.parseInt(first[2]!, 10) : 1, items }, i];
}

/** The document's title (its first heading) and its first paragraph as plain text. */
export function summarise(blocksOrSrc: Block[] | string): { title: string; summary: string } {
  const bs = typeof blocksOrSrc === "string" ? parseMarkdown(blocksOrSrc) : blocksOrSrc;
  const title = bs.find((b) => b.kind === "heading")?.text ?? "";
  const para = bs.find((b): b is Extract<Block, { kind: "paragraph" }> => b.kind === "paragraph")?.text ?? "";
  return { title: plain(title), summary: plain(para) };
}

/** Inline Markdown reduced to its text: code keeps its characters, emphasis loses its marks. */
export function plain(text: string): string {
  return text
    .split(/(`[^`]*`)/)
    .map((part) =>
      part.startsWith("`") && part.endsWith("`") && part.length > 1
        ? part.slice(1, -1)
        : part
            .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
            .replace(/(\*\*|__)(?=\S)(.+?)\1/g, "$2")
            .replace(/(^|[^\w*])\*(?=\S)([^*]+?)\*(?!\w)/g, "$1$2")
            .replace(/\\([\\`*_{}[\]()#+\-.!|])/g, "$1"),
    )
    .join("")
    .replace(/\s+/g, " ")
    .trim();
}

/** Every heading, for a table of contents and for checking anchors. */
export function headings(bs: Block[]): Extract<Block, { kind: "heading" }>[] {
  const out: Extract<Block, { kind: "heading" }>[] = [];
  const walk = (list: Block[]) => {
    for (const b of list) {
      if (b.kind === "heading") out.push(b);
      else if (b.kind === "quote") walk(b.blocks);
      else if (b.kind === "list") for (const it of b.items) walk(it.children);
    }
  };
  walk(bs);
  return out;
}
