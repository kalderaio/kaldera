/**
 * Markdown for the help centre's runbooks, parsed into blocks of plain text: the subset the runbooks use
 * (headings, paragraphs, lists, fenced code, tables, block quotes). Markdown.tsx renders the blocks and their
 * inline marks; no HTML in the source is ever interpreted, so a runbook cannot inject markup.
 */
export type Block =
  | { kind: "heading"; level: number; text: string }
  | { kind: "paragraph"; text: string }
  | { kind: "list"; ordered: boolean; items: string[] }
  | { kind: "code"; lang: string; text: string }
  | { kind: "table"; header: string[]; rows: string[][] }
  | { kind: "quote"; text: string };

const cells = (line: string) =>
  line
    .trim()
    .replace(/^\||\|$/g, "")
    .split("|")
    .map((c) => c.trim());

export function parseBlocks(src: string): Block[] {
  const lines = src.replace(/\r\n?/g, "\n").split("\n");
  const out: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (line.trim() === "") {
      i++;
      continue;
    }
    const fence = /^```(\S*)/.exec(line);
    if (fence) {
      const body: string[] = [];
      i++;
      while (i < lines.length && !lines[i]!.startsWith("```")) body.push(lines[i++]!);
      i++; // the closing fence
      out.push({ kind: "code", lang: fence[1] ?? "", text: body.join("\n") });
      continue;
    }
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    if (h) {
      out.push({ kind: "heading", level: h[1]!.length, text: h[2]!.trim() });
      i++;
      continue;
    }
    if (line.trim().startsWith("|") && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1]!)) {
      const header = cells(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i]!.trim().startsWith("|")) rows.push(cells(lines[i++]!));
      out.push({ kind: "table", header, rows });
      continue;
    }
    const item = /^\s*([-*+]|\d+[.)])\s+(.*)$/;
    const m = item.exec(line);
    if (m) {
      const ordered = /\d/.test(m[1]!);
      const items: string[] = [];
      while (i < lines.length) {
        const mm = item.exec(lines[i]!);
        if (mm) {
          items.push(mm[2]!);
          i++;
        } else if (lines[i]!.trim() !== "" && /^\s{2,}/.test(lines[i]!) && items.length) {
          items[items.length - 1] += " " + lines[i]!.trim(); // a continuation line
          i++;
        } else break;
      }
      out.push({ kind: "list", ordered, items });
      continue;
    }
    if (line.startsWith(">")) {
      const q: string[] = [];
      while (i < lines.length && lines[i]!.startsWith(">")) q.push(lines[i++]!.replace(/^>\s?/, ""));
      out.push({ kind: "quote", text: q.join(" ") });
      continue;
    }
    const p: string[] = [];
    while (
      i < lines.length &&
      lines[i]!.trim() !== "" &&
      !/^(#{1,6}\s|```|>|\s*([-*+]|\d+[.)])\s)/.test(lines[i]!) &&
      !lines[i]!.trim().startsWith("|")
    )
      p.push(lines[i++]!.trim());
    out.push({ kind: "paragraph", text: p.join(" ") });
  }
  return out;
}

/** The first heading (the document's title) and the first paragraph (its summary). */
export function summarise(src: string): { title: string; summary: string } {
  const blocks = parseBlocks(src);
  const title = blocks.find((b): b is Extract<Block, { kind: "heading" }> => b.kind === "heading")?.text ?? "";
  const para = blocks.find((b): b is Extract<Block, { kind: "paragraph" }> => b.kind === "paragraph")?.text ?? "";
  const plain = para.replace(/[`*]/g, "").replace(/\[([^\]]+)\]\([^)]+\)/g, "$1");
  return { title, summary: plain.length > 180 ? `${plain.slice(0, 177).trimEnd()}…` : plain };
}
