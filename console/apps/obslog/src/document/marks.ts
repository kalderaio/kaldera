/**
 * The small set of marks a block's text may hold, read into paragraphs and written back: **bold**, *italic*,
 * __underlined__, {:center} at a paragraph's start, "- " and "1. " lists, {codes} for values, and a backslash that keeps
 * the next mark as written. The server's plainText reads the same marks.
 */
export type Align = "center" | "right" | "justify";
export type Style = { b?: true; i?: true; u?: true };
export type Inline = Style & ({ text: string } | { code: string } | { br: true });
export type Para = { kind: "p"; align?: Align; body: Inline[] } | { kind: "ul" | "ol"; start?: number; items: Inline[][] };

const CODE = /^\{([A-Za-z0-9_][A-Za-z0-9_.:-]*)\}/;
const ALIGN = /^\{:(center|right|justify)\}/;
const MARKS = [["**", "b"], ["__", "u"], ["*", "i"]] as const;

export function readInline(s: string): Inline[] {
  const out: Inline[] = [];
  const on: Style = {};
  let run = "";
  const flush = () => {
    if (run) out.push({ text: run, ...on });
    run = "";
  };
  for (let i = 0; i < s.length; ) {
    const rest = s.slice(i);
    if (rest[0] === "\\" && /[*_\\.)-]/.test(rest[1] ?? "")) {
      run += rest[1];
      i += 2;
      continue;
    }
    if (rest[0] === "\n") {
      flush();
      out.push({ br: true, ...on });
      i++;
      continue;
    }
    const code = CODE.exec(rest);
    if (code) {
      flush();
      out.push({ code: code[1]!, ...on });
      i += code[0].length;
      continue;
    }
    const mark = MARKS.find(([m, k]) => rest.startsWith(m) && (on[k] || opens(rest, m)));
    if (mark) {
      flush();
      if (on[mark[1]]) delete on[mark[1]];
      else on[mark[1]] = true;
      i += mark[0].length;
      continue;
    }
    run += rest[0];
    i++;
  }
  flush();
  return out;
}

/** A mark opens only when the same mark closes it later; otherwise it is an ordinary character. */
function opens(rest: string, m: string): boolean {
  if (/^\s?$/.test(rest[m.length] ?? "")) return false;
  for (let i = m.length; i < rest.length; ) {
    if (rest[i] === "\\") i += 2;
    else if (m === "*" && rest.startsWith("**", i) && rest[i + 2] !== "*") i += 2;
    else if (i > m.length && rest.startsWith(m, i) && !/\s/.test(rest[i - 1]!)) return true;
    else i++;
  }
  return false;
}

const escape = (s: string) => s.replace(/[*_\\]/g, "\\$&");

export function writeInline(body: Inline[]): string {
  const on: Style = {};
  let out = "";
  const flat = body.flatMap((x): Inline[] => {
    if (!("text" in x) || !(x.b || x.i || x.u)) return [x];
    // A mark cannot stand beside a space, so the spaces at a run's ends go without.
    const [, a, mid, z] = /^(\s*)([\s\S]*?)(\s*)$/.exec(x.text)!;
    return [...(a ? [{ text: a }] : []), ...(mid ? [{ ...x, text: mid }] : []), ...(z ? [{ text: z }] : [])];
  });
  const styleAt = (k: number): Style => {
    const x = flat[k]!;
    if (!("br" in x) && !("text" in x && !x.text.trim())) return x;
    const [a, z] = [flat.slice(0, k).reverse().find(solid), flat.slice(k + 1).find(solid)];
    return { ...(a?.b && z?.b ? { b: true } : {}), ...(a?.i && z?.i ? { i: true } : {}), ...(a?.u && z?.u ? { u: true } : {}) };
  };
  flat.forEach((x, k) => {
    const want = styleAt(k);
    for (const [m, key] of MARKS) if (on[key] && !want[key]) { out += m; delete on[key]; }
    for (const [m, key] of MARKS) if (!on[key] && want[key]) { out += m; on[key] = true; }
    out += "text" in x ? escape(x.text) : "code" in x ? `{${x.code}}` : "\n";
  });
  for (const [m, key] of MARKS) if (on[key]) out += m;
  return out;
}

const solid = (x: Inline) => "code" in x || ("text" in x && !!x.text.trim());

const UL = /^\s*-(?:\s+(.*))?$/;
const OL = /^\s*(\d{1,4})[.)](?:\s+(.*))?$/;

export function readText(text: string): Para[] {
  return text.replace(/^\s*\n|\s+$/g, "").split(/\n[^\S\n]*(?:\n[^\S\n]*)+/).filter(Boolean).flatMap((part) => {
    const out: Para[] = [];
    let lines: string[] = [];
    const flush = () => {
      if (lines.length) out.push(readPara(lines.join("\n")));
      lines = [];
    };
    for (const line of part.split("\n")) {
      const ul = UL.exec(line);
      const ol = OL.exec(line);
      if (!ul && !ol) {
        lines.push(line);
        continue;
      }
      flush();
      const kind = ul ? "ul" : "ol";
      const body = readInline(ul?.[1] ?? ol?.[2] ?? "");
      const last = out.at(-1);
      if (last && last.kind === kind) last.items.push(body);
      else out.push({ kind, items: [body], ...(ol && ol[1] !== "1" ? { start: Number(ol[1]) } : {}) });
    }
    flush();
    return out;
  });
}

function readPara(s: string): Para {
  if (s === "\\") return { kind: "p", body: [] };
  const a = ALIGN.exec(s);
  return { kind: "p", ...(a ? { align: a[1] as Align } : {}), body: readInline(a ? s.slice(a[0].length) : s) };
}

/** A heading, caption or signature: one paragraph, in which every new line is a line break. */
export function readLine(s: string): { align?: Align; body: Inline[] } {
  const a = ALIGN.exec(s);
  return { ...(a ? { align: a[1] as Align } : {}), body: readInline(a ? s.slice(a[0].length) : s) };
}

export const writeLine = (align: Align | null | undefined, body: Inline[]) => {
  const s = writeInline(body);
  return s && align ? `{:${align}}${s}` : s;
};

export function writeText(paras: Para[]): string {
  const list = [...paras];
  while (list.length && isEmpty(list.at(-1)!)) list.pop();
  return list.map((p) => {
    if (p.kind !== "p") return p.items.map((x, i) => `${p.kind === "ul" ? "-" : `${(p.start ?? 1) + i}.`} ${writeInline(x).replaceAll("\n", " ")}`.trimEnd()).join("\n");
    // Two breaks in a row would read as a new paragraph.
    const s = writeInline(p.body).split("\n").map((l) => l.replace(/^(\s*)-(?=\s|$)/, "$1\\-").replace(/^(\s*\d{1,4})([.)])(?=\s|$)/, "$1\\$2")).join("\n").replace(/\n(\s*\n)+/g, "\n").trim();
    return s ? `${p.align ? `{:${p.align}}` : ""}${s}` : "\\";
  }).join("\n\n");
}

const isEmpty = (p: Para) => (p.kind === "p" ? !p.body.some((x) => "code" in x || ("text" in x && x.text.trim())) : p.items.every((i) => !i.length));

/** The words alone, with values in place of their codes. */
export const plain = (s: string, values: Record<string, string>) =>
  readLine(s).body.map((x) => ("text" in x ? x.text : "code" in x ? (Object.hasOwn(values, x.code) ? values[x.code]! : `{${x.code}}`) : " ")).join("");
