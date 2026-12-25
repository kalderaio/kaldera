// Moves the user-visible strings of a .tsx file into a message catalog.
//
//   node packages/i18n/tools/extract.mjs <file.tsx> <messagesIdentifier> <importPath> [--write]
//
// It finds the same text the i18n test does (JSX text, text attributes, literals rendered in JSX expressions) plus
// the arguments of setLocalError/setError/new Error, replaces each with t("key") inside components (a hook) or
// format(M, "key") elsewhere, and prints the English catalog. Template literals become ICU messages with arguments.
// Review the output: keys are generated from the text, and the Indonesian catalog is written by hand.
import { readFileSync, writeFileSync } from "node:fs";
import { parseAst } from "rolldown/parseAst";

const [file, M, importPath] = process.argv.slice(2);
const write = process.argv.includes("--write");
const src = readFileSync(file, "utf8");
const ast = parseAst(src, { lang: "tsx" });

const USER_ATTRS = new Set([
  "title", "label", "description", "placeholder", "hint", "alt", "aria-label", "aria-description", "summary", "noun",
  "centreLabel", "submitLabel", "emptyText", "heading", "caption", "legend", "tooltip", "message", "header", "content",
  "info", "text", "loadingText", "filterPlaceholder",
]);
const ERROR_CALLS = new Set(["setLocalError", "setError", "setLegacyError"]);
const hasWords = (s) => /\p{L}{2,}/u.test(s);

// Parent links, so each string can find the component it lives in.
const parent = new Map();
(function link(n, p) {
  if (!n || typeof n !== "object") return;
  if (Array.isArray(n)) return n.forEach((c) => link(c, p));
  if (typeof n.type === "string" && p) parent.set(n, p);
  for (const k of Object.keys(n)) if (k !== "start" && k !== "end") link(n[k], typeof n.type === "string" ? n : p);
})(ast, null);

const catalog = new Map(); // text → key
const used = new Set();
function keyFor(text) {
  if (catalog.has(text)) return catalog.get(text);
  const words = text.replace(/\{[^}]*\}/g, " ").replace(/[^\p{L}\p{N} ]/gu, " ").trim().split(/\s+/).filter(Boolean).slice(0, 4);
  let base = words.map((w, i) => (i === 0 ? w.toLowerCase() : w[0].toUpperCase() + w.slice(1).toLowerCase())).join("") || "text";
  if (/^\d/.test(base)) base = "t" + base;
  let k = base;
  for (let i = 2; used.has(k); i++) k = base + i;
  used.add(k);
  catalog.set(text, k);
  return k;
}

/** The nearest enclosing React component (capitalised function), or null for helpers and module scope. */
function componentOf(node) {
  for (let p = parent.get(node); p; p = parent.get(p)) {
    if (p.type === "FunctionDeclaration" && /^[A-Z]/.test(p.id?.name ?? "")) return p;
    if ((p.type === "ArrowFunctionExpression" || p.type === "FunctionExpression") && p.body?.type === "BlockStatement") {
      const d = parent.get(p);
      if (d?.type === "VariableDeclarator" && /^[A-Z]/.test(d.id?.name ?? "")) return p;
    }
    if (p.type === "ClassDeclaration") return null;
  }
  return null;
}
const edits = []; // { start, end, text }
const components = new Set();

function call(node, key, args) {
  const comp = componentOf(node);
  const a = args.length ? `, { ${args.map(([n, e]) => (n === e ? n : `${n}: ${e}`)).join(", ")} }` : "";
  if (comp) {
    components.add(comp);
    return `t("${key}"${a})`;
  }
  return `format(${M}, "${key}"${a})`;
}

function templateMessage(node) {
  let text = "";
  const args = [];
  node.quasis.forEach((q, i) => {
    text += q.value.cooked.replace(/'/g, "''").replace(/[{}]/g, (c) => `'${c}'`);
    if (i < node.expressions.length) {
      const e = node.expressions[i];
      const code = src.slice(e.start, e.end);
      const name = e.type === "Identifier" ? e.name : e.type === "MemberExpression" && !e.computed ? e.property.name : `v${args.length}`;
      let n = name;
      for (let j = 2; args.some(([x]) => x === n); j++) n = name + j;
      args.push([n, code]);
      text += `{${n}}`;
    }
  });
  return { text: text.trim(), args };
}

function replaceLiteral(node, inJsxAttr) {
  if (node.type === "Literal" && typeof node.value === "string" && hasWords(node.value)) {
    const key = keyFor(node.value.trim().replace(/'/g, "''"));
    const c = call(node, key, []);
    edits.push({ start: node.start, end: node.end, text: inJsxAttr ? `{${c}}` : c });
  } else if (node.type === "TemplateLiteral" && node.quasis.some((q) => hasWords(q.value.cooked))) {
    const { text, args } = templateMessage(node);
    const key = keyFor(text);
    edits.push({ start: node.start, end: node.end, text: call(node, key, args) });
  }
}

function rendered(node) {
  if (!node) return;
  switch (node.type) {
    case "Literal":
    case "TemplateLiteral":
      return replaceLiteral(node, false);
    case "ConditionalExpression":
      rendered(node.consequent);
      return rendered(node.alternate);
    case "LogicalExpression":
      if (node.operator !== "&&") rendered(node.left);
      return rendered(node.right);
    case "ParenthesizedExpression":
    case "TSAsExpression":
      return rendered(node.expression);
  }
}

(function visit(n) {
  if (!n || typeof n !== "object") return;
  if (Array.isArray(n)) return n.forEach(visit);
  if (n.type === "JSXElement" || n.type === "JSXFragment") {
    for (const c of n.children ?? []) {
      if (c.type === "JSXText" && hasWords(c.value)) {
        const lead = c.value.match(/^\s*/)[0];
        const trail = c.value.match(/\s*$/)[0];
        const text = c.value.trim().replace(/\s+/g, " ");
        const key = keyFor(text.replace(/'/g, "''"));
        edits.push({ start: c.start, end: c.end, text: `${lead.includes("\n") ? lead : lead ? " " : ""}{${call(c, key, [])}}${trail.includes("\n") ? trail : trail ? " " : ""}` });
      } else if (c.type === "JSXExpressionContainer") rendered(c.expression);
    }
    for (const attr of n.openingElement?.attributes ?? []) {
      if (attr.type !== "JSXAttribute" || !USER_ATTRS.has(attr.name?.name)) continue;
      if (attr.value?.type === "Literal") replaceLiteral(attr.value, true);
      else if (attr.value?.type === "JSXExpressionContainer") rendered(attr.value.expression);
    }
  }
  if (n.type === "CallExpression" && ERROR_CALLS.has(n.callee?.name) && n.arguments[0]) replaceLiteral(n.arguments[0], false);
  if (n.type === "NewExpression" && n.callee?.name === "Error" && n.arguments[0]) replaceLiteral(n.arguments[0], false);
  for (const k of Object.keys(n)) if (k !== "start" && k !== "end") visit(n[k]);
})(ast.body);

// One `const t = useT(M);` at the top of each component that now uses t.
for (const comp of components) {
  const body = comp.body;
  edits.push({ start: body.start + 1, end: body.start + 1, text: `\n  const t = useT(${M});` });
}

let out = src;
for (const e of edits.sort((a, b) => b.start - a.start || b.end - a.end)) out = out.slice(0, e.start) + e.text + out.slice(e.end);
const needsFormat = out.includes(`format(${M},`);
const imports = [`import { ${["useT", needsFormat ? "format" : null].filter(Boolean).join(", ")} } from "@openkaldera/i18n";`, `import { ${M} } from "${importPath}";`];
const firstImportEnd = out.indexOf("\n", out.search(/^import .*;$/m));
if (!out.includes(`from "${importPath}"`)) out = out.slice(0, firstImportEnd + 1) + imports.join("\n") + "\n" + out.slice(firstImportEnd + 1);

if (write) writeFileSync(file, out);
const entries = [...catalog.entries()].map(([text, key]) => `    ${key}: ${JSON.stringify(text)},`);
console.log(entries.join("\n"));
console.error(`${catalog.size} messages, ${components.size} components`);
