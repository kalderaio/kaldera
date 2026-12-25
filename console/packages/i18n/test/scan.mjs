// Finds user-visible text that does not go through the i18n layer. Used by i18n.test.ts and runnable
// alone: node packages/i18n/test/scan.mjs  → prints every finding.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { parseAst } from "rolldown/parseAst";

// Attributes whose string values are shown to people (or read by assistive technology).
const USER_ATTRS = new Set([
  "title", "label", "description", "placeholder", "hint", "alt", "aria-label", "aria-description",
  "aria-roledescription", "aria-valuetext", "summary", "noun", "centreLabel", "submitLabel", "emptyText",
  "heading", "caption", "legend", "tooltip", "message", "header", "content", "info", "text", "loadingText",
]);
// Strings that are not language: codes, units, symbols. Anything else is a finding.
const ALLOW = /^[\s\d.,:;·•—–\-+×/%()[\]|#*@&=<>!?'"…→←↑↓°µ]*$|^(kaldera|Esc|⌘K|UTC|GVP|FDSN|SID|WGS 84|UCUM|RSAM|HHZ|ID|SDS|URL|JSON|CSV|miniSEED|API|ms|Hz|m|kB|KB|MB|v\d.*)$/;

// Units and codes that may stand beside numbers and symbols, as in "0.5 km" or "% · cc".
const UNITS = new Set(["km", "MW", "µrad", "cc", "dv/v", "NET.STA", "https://"]);
const onlyUnits = (s) => s.trim().split(/\s+/).every((w) => UNITS.has(w) || ALLOW.test(w));

const hasWords = (s) => /\p{L}{2,}/u.test(s) && !ALLOW.test(s.trim()) && !onlyUnits(s);

function files(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (name === "node_modules" || name === "test") continue;
    if (statSync(p).isDirectory()) out.push(...files(p));
    else if (p.endsWith(".tsx") && !p.endsWith(".test.tsx")) out.push(p);
  }
  return out;
}

function lineOf(src, offset) {
  return src.slice(0, offset).split("\n").length;
}

/** Walks an expression in a rendered position and reports literal text. Calls are not entered (t(...) and
 *  formatters take keys and values, not text). */
function rendered(node, report) {
  if (!node) return;
  switch (node.type) {
    case "Literal":
      if (typeof node.value === "string" && hasWords(node.value)) report(node, node.value);
      return;
    case "TemplateLiteral":
      for (const q of node.quasis) if (hasWords(q.value.cooked ?? "")) return report(node, q.value.cooked);
      for (const e of node.expressions ?? []) rendered(e, report);
      return;
    case "ConditionalExpression":
      rendered(node.consequent, report);
      rendered(node.alternate, report);
      return;
    case "LogicalExpression":
      if (node.operator !== "&&") rendered(node.left, report);
      rendered(node.right, report);
      return;
    case "BinaryExpression":
      if (node.operator === "+") {
        rendered(node.left, report);
        rendered(node.right, report);
      }
      return;
    case "TSAsExpression":
    case "ParenthesizedExpression":
      rendered(node.expression, report);
      return;
    default:
      return;
  }
}

export function scan(root) {
  const findings = [];
  const dirs = ["packages", "apps"].flatMap((d) => readdirSync(join(root, d)).map((n) => join(root, d, n, "src")));
  for (const dir of dirs) {
    let list = [];
    try {
      list = files(dir);
    } catch {
      continue;
    }
    for (const file of list) {
      const src = readFileSync(file, "utf8");
      const ast = parseAst(src, { lang: "tsx" });
      const report = (node, text) =>
        findings.push({ file: relative(root, file), line: lineOf(src, node.start), text: String(text).trim().slice(0, 60) });
      const visit = (n) => {
        if (!n || typeof n !== "object") return;
        if (Array.isArray(n)) return n.forEach(visit);
        if (n.type === "JSXElement" || n.type === "JSXFragment") {
          // <code>, <kbd> and <samp> hold identifiers (scopes, commands, keys), not language.
          const tag = n.openingElement?.name?.name;
          if (tag === "code" || tag === "kbd" || tag === "samp") return;
          // Text children and expression children are rendered.
          for (const c of n.children ?? []) {
            if (c.type === "JSXText" && hasWords(c.value)) report(c, c.value);
            else if (c.type === "JSXExpressionContainer" && c.expression) rendered(c.expression, report);
          }
          // Only attributes that people see or hear are checked; className, role, id and the like are not text.
          for (const attr of n.openingElement?.attributes ?? []) {
            if (attr.type !== "JSXAttribute") continue;
            const name = typeof attr.name?.name === "string" ? attr.name.name : "";
            if (!USER_ATTRS.has(name)) continue;
            if (attr.value?.type === "Literal") rendered(attr.value, report);
            else if (attr.value?.type === "JSXExpressionContainer") rendered(attr.value.expression, report);
          }
        }
        for (const k of Object.keys(n)) if (k !== "parent") visit(n[k]);
      };
      visit(ast.body);
    }
  }
  // Attribute expressions can be reported twice; remove exact duplicates.
  const seen = new Set();
  return findings.filter((f) => {
    const k = `${f.file}:${f.line}:${f.text}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split("/").pop())) {
  const out = scan(new URL("../../..", import.meta.url).pathname);
  for (const f of out) console.log(`${f.file}:${f.line}  ${f.text}`);
  console.log(`${out.length} hard-coded strings`);
}
