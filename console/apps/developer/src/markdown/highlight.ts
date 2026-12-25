/** Light syntax highlighting: comments, strings, numbers and keywords, enough to read a snippet at a glance. */
export type Token = { kind: "comment" | "string" | "number" | "keyword" | "plain"; text: string };

const KEYWORDS: Record<string, string[]> = {
  go: ["package", "import", "func", "return", "if", "else", "for", "range", "var", "const", "type", "struct", "interface", "go", "defer", "nil", "true", "false", "map", "chan", "select", "case", "switch", "default", "break", "continue"],
  ts: ["import", "export", "from", "const", "let", "function", "return", "if", "else", "for", "of", "in", "await", "async", "new", "class", "type", "interface", "extends", "true", "false", "null", "undefined", "default", "as"],
  py: ["import", "from", "def", "return", "if", "elif", "else", "for", "in", "with", "as", "class", "None", "True", "False", "and", "or", "not", "while", "try", "except", "raise", "lambda", "yield", "async", "await"],
  rust: ["use", "fn", "let", "mut", "pub", "struct", "enum", "impl", "match", "if", "else", "for", "in", "return", "Some", "None", "Ok", "Err", "self", "Self", "mod", "crate", "true", "false", "as", "ref", "move"],
  sh: ["export", "cd", "if", "then", "fi", "for", "do", "done", "echo", "make", "npm", "go", "docker", "kubectl", "curl", "git", "sudo", "cargo", "pip", "python", "python3"],
  yaml: ["true", "false", "null"],
  sql: ["select", "from", "where", "insert", "into", "values", "update", "set", "delete", "create", "table", "and", "or", "order", "by", "group", "limit", "join", "on", "as"],
};

const ALIASES: Record<string, string> = {
  golang: "go", typescript: "ts", tsx: "ts", js: "ts", javascript: "ts", jsx: "ts", json: "json", python: "py",
  rs: "rust", bash: "sh", shell: "sh", console: "sh", zsh: "sh", yml: "yaml", http: "sh",
};

export function language(lang: string): string {
  const l = lang.toLowerCase();
  return ALIASES[l] ?? l;
}

const LINE_COMMENT: Record<string, RegExp> = {
  go: /\/\/[^\n]*/y, ts: /\/\/[^\n]*/y, rust: /\/\/[^\n]*/y, py: /#[^\n]*/y, sh: /#[^\n]*/y, yaml: /#[^\n]*/y, sql: /--[^\n]*/y,
};

/** Splits code into tokens. An unknown language gets strings and numbers only. */
export function tokenize(code: string, lang: string): Token[] {
  const l = language(lang);
  const words = new Set(KEYWORDS[l] ?? []);
  const comment = LINE_COMMENT[l];
  const out: Token[] = [];
  let plainStart = 0;
  let i = 0;
  const push = (kind: Token["kind"], end: number) => {
    if (i > plainStart) out.push({ kind: "plain", text: code.slice(plainStart, i) });
    out.push({ kind, text: code.slice(i, end) });
    i = end;
    plainStart = end;
  };
  const at = (re: RegExp) => {
    re.lastIndex = i;
    const m = re.exec(code);
    return m ? i + m[0].length : -1;
  };
  while (i < code.length) {
    const c = code[i]!;
    const prev = i > 0 ? code[i - 1]! : " ";
    let end: number;
    if (comment && (c === "/" || c === "#" || c === "-") && /[\s(;,]/.test(prev) && (end = at(comment)) > 0) push("comment", end);
    else if (comment && i === 0 && (end = at(comment)) > 0) push("comment", end);
    else if (l !== "rust" && c === "/" && code[i + 1] === "*" && (l === "go" || l === "ts")) push("comment", (code.indexOf("*/", i + 2) + 1 || code.length - 1) + 1);
    else if (c === '"' || c === "'" || (c === "`" && (l === "ts" || l === "go"))) {
      if (c === "'" && (l === "rust" || l === "sh" || l === "yaml") && /\w/.test(prev)) {
        i++;
        continue;
      }
      let j = i + 1;
      while (j < code.length && code[j] !== c && !(c !== "`" && code[j] === "\n")) j += code[j] === "\\" ? 2 : 1;
      push("string", Math.min(j + 1, code.length));
    } else if (/\d/.test(c) && !/[\w.]/.test(prev) && (end = at(/\d[\d_]*(\.\d+)?([eE][+-]?\d+)?/y)) > 0) push("number", end);
    else if (/[A-Za-z_]/.test(c) && !/[\w.$-]/.test(prev) && (end = at(/[A-Za-z_][\w]*/y)) > 0) {
      const w = code.slice(i, end);
      if (words.has(l === "sql" ? w.toLowerCase() : w)) push("keyword", end);
      else i = end;
    } else i++;
  }
  if (i > plainStart) out.push({ kind: "plain", text: code.slice(plainStart, i) });
  return out;
}
