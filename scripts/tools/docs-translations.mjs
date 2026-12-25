#!/usr/bin/env node
/**
 * The state of the translated guides (docs/<language>/). With no arguments, lists the guides whose English version has
 * changed since they were translated, and those not translated yet. It never fails for these: English comes first.
 *
 *   node scripts/tools/docs-translations.mjs
 *   node scripts/tools/docs-translations.mjs --done docs/id/getting-started/running.md …
 *
 * --done records that a translation matches the English file as it is now. Its first line then names that version.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const LANGUAGES = ["id"];
const LINE = /^<!-- Translated from \S+ version ([0-9a-f]{12}) -->\s*/;

const from = process.cwd();
process.chdir(join(dirname(fileURLToPath(import.meta.url)), "../.."));

/** The same as in console/apps/developer/src/build/contentPlugin.ts. */
const version = (file) => createHash("sha256").update(readFileSync(file, "utf8").replace(/\r\n/g, "\n")).digest("hex").slice(0, 12);
const guides = (dir) =>
  readdirSync(dir, { recursive: true })
    .map((f) => f.split("\\").join("/"))
    .filter((f) => f.endsWith(".md"))
    .sort();

const args = process.argv.slice(2);
if (args[0] === "--done" && args.length > 1) {
  for (const arg of args.slice(1)) {
    const file = relative(process.cwd(), resolve(from, arg));
    const [docs, language, ...rest] = file.split("/");
    const english = join("docs", ...rest);
    if (docs !== "docs" || !LANGUAGES.includes(language) || !existsSync(file) || !existsSync(english)) {
      console.error(`${file} is not a translation of a guide in docs/`);
      process.exit(1);
    }
    writeFileSync(file, `<!-- Translated from ${relative(dirname(file), english)} version ${version(english)} -->\n\n${readFileSync(file, "utf8").replace(LINE, "")}`);
    console.log(`${file}: matches ${english} as it is now`);
  }
} else if (args.length) {
  console.error("usage: docs-translations.mjs [--done <translated file>…]");
  process.exit(2);
} else {
  const english = guides("docs").filter((f) => !LANGUAGES.includes(f.split("/")[0]));
  for (const language of LANGUAGES) {
    const missing = [];
    const stale = [];
    for (const f of english) {
      const file = `docs/${language}/${f}`;
      if (!existsSync(file)) missing.push(f);
      else if (LINE.exec(readFileSync(file, "utf8"))?.[1] !== version(`docs/${f}`)) stale.push(f);
    }
    console.log(`${language}: ${english.length - missing.length} of ${english.length} files translated, ${stale.length} out of date`);
    for (const f of stale) console.log(process.env.GITHUB_ACTIONS ? `::warning file=docs/${language}/${f}::docs/${f} has changed since this was translated` : `  out of date: docs/${language}/${f}`);
    if (missing.length && !process.env.GITHUB_ACTIONS) console.log(`  not translated: ${missing.join(", ")}`);
  }
}
