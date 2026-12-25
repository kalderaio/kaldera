/**
 * The Developer app's content: the repository's guides, API specifications, permission table, authorization model
 * and SDK read-mes, bundled at build time as one lazily loaded module (`virtual:developer-content`), and the guides'
 * sections and titles as a small one for the side navigation (`virtual:developer-nav`). YAML is parsed here, so the
 * browser gets JSON. The paths come from the console's Vite configuration.
 *
 * Guides are found by folder: every Markdown file under the index's folder, its section the first folder below it.
 * Sections and guides follow the order the index links them in; others follow, by name. A guide's title is its first
 * heading, a section's title the index heading above its first link.
 *
 * A translation is a file at the same path under the language's folder (`docs/id/` for Indonesian). Its first line names
 * the version of the English file it was made from (scripts/tools/docs-translations.mjs writes it).
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { CORE_SCHEMA, load } from "js-yaml";
import type { Plugin } from "vite";
import { rewriteLinks } from "../content/links";
import type { ApiBase, Content, Doc, NavSection, Section, Translation } from "../content/types";

/** A piece of an SDK page: a whole file, one section of a guide, or a Rust crate's doc comment. */
export type SdkPart = { file: string; heading?: string; section?: string; rustdoc?: boolean };

export type DeveloperContentOptions = {
  /** The repository root; every other path is relative to it. */
  root: string;
  /** The documentation index, at the top of the guides' folder. */
  index: string;
  /** Languages with a folder of translations beside the English guides, by locale. */
  languages?: string[];
  openapi: string;
  permissions: string;
  model: string;
  /** Other contract files a document may link to, and the page that shows them. */
  pages?: Record<string, string>;
  sdks: { id: string; parts: SdkPart[] }[];
  /** Entry points named by the home page, as repository paths with an optional #anchor. */
  links: Record<string, string>;
  api: {
    /** The console's proxy prefixes (/api/<service>). A spec named like a prefix is reached through it. */
    proxies: string[];
    /** Services answered in the browser by an app's preview model, under /api/<service>. */
    previews: string[];
    /** Specs whose paths are served by several services: path prefix → proxy prefix. */
    routes: Record<string, Record<string, string>>;
  };
};

const ID = "virtual:developer-content";
const RESOLVED = "\0" + ID;
const NAV_ID = "virtual:developer-nav";
const NAV_RESOLVED = "\0" + NAV_ID;

/** Markdown files under `dir`, as paths relative to it. */
function mdFiles(dir: string, sub = ""): string[] {
  return readdirSync(join(dir, sub), { withFileTypes: true })
    .flatMap((e) => (e.isDirectory() ? mdFiles(dir, join(sub, e.name)) : e.name.endsWith(".md") ? [join(sub, e.name)] : []))
    .sort();
}

const firstHeading = (md: string) => /^#\s+(.+?)\s*$/m.exec(md)?.[1] ?? "";

/**
 * The guides in reading order with their sections, from the index: the order of its links, and the `##` heading
 * above each section's first link as the section's title.
 */
export function orderGuides(index: string, files: string[]): { files: string[]; sections: Section[] } {
  const linked: string[] = [];
  const headingOf = new Map<string, string>();
  let heading = "";
  for (const line of index.split("\n")) {
    const h = /^##\s+(.+?)\s*$/.exec(line);
    if (h) heading = h[1]!;
    for (const m of line.matchAll(/\]\(([^)#\s]+\.md)(?:#[^)]*)?\)/g)) {
      const f = m[1]!.replace(/^\.\//, "");
      if (!files.includes(f) || linked.includes(f)) continue;
      linked.push(f);
      const s = sectionOf(f);
      if (!headingOf.has(s) && heading) headingOf.set(s, heading);
    }
  }
  const ordered = [...linked, ...files.filter((f) => !linked.includes(f))];
  const ids = [...new Set(ordered.map(sectionOf))];
  const byId = (f: string) => ids.indexOf(sectionOf(f));
  const sorted = ordered.map((f, i) => ({ f, i })).sort((a, b) => byId(a.f) - byId(b.f) || a.i - b.i).map((x) => x.f);
  const title = (id: string) => headingOf.get(id) ?? (id ? id.charAt(0).toUpperCase() + id.slice(1).replace(/-/g, " ") : "");
  return { files: sorted, sections: ids.map((id) => ({ id, title: title(id) })) };
}

const sectionOf = (f: string) => (f.includes("/") ? f.slice(0, f.indexOf("/")) : "");

/** A file's version, as a translation's first line names it. The same as in scripts/tools/docs-translations.mjs. */
const version = (text: string) => createHash("sha256").update(text.replace(/\r\n/g, "\n")).digest("hex").slice(0, 12);

/** A translation's text without its version line, and whether its English file has changed since. */
export function readTranslation(text: string, english: string): { source: string; stale: boolean } {
  const m = /^<!-- Translated from \S+ version ([0-9a-f]{12}) -->\s*/.exec(text);
  return { source: m ? text.slice(m[0].length) : text, stale: m?.[1] !== version(english) };
}

/** The part of a Markdown file under `heading`, without the heading line, up to the next heading as high. */
function section(md: string, heading: string): string {
  const lines = md.split("\n");
  const start = lines.findIndex((l) => new RegExp(`^#{1,6}\\s+${heading.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*$`).test(l));
  if (start < 0) throw new Error(`developer content: no section "${heading}"`);
  const level = /^#+/.exec(lines[start]!)![0].length;
  let end = lines.length;
  let fenced = false;
  for (let i = start + 1; i < lines.length; i++) {
    if (/^\s*```/.test(lines[i]!)) fenced = !fenced;
    const h = !fenced && /^(#{1,6})\s/.exec(lines[i]!);
    if (h && h[1]!.length <= level) {
      end = i;
      break;
    }
  }
  return lines.slice(start + 1, end).join("\n");
}

/** Headings shifted so the highest becomes `top`, outside code. */
function shiftHeadings(md: string, top: number): string {
  let fenced = false;
  const levels: number[] = [];
  for (const l of md.split("\n")) {
    if (/^\s*```/.test(l)) fenced = !fenced;
    const h = !fenced && /^(#{1,6})\s/.exec(l);
    if (h) levels.push(h[1]!.length);
  }
  const by = levels.length ? top - Math.min(...levels) : 0;
  fenced = false;
  return md
    .split("\n")
    .map((l) => {
      if (/^\s*```/.test(l)) fenced = !fenced;
      const h = !fenced && /^(#{1,6})(\s.*)$/.exec(l);
      return h ? "#".repeat(Math.min(6, h[1]!.length + by)) + h[2] : l;
    })
    .join("\n");
}

function rustdoc(src: string): string {
  return src
    .split("\n")
    .filter((l) => l.startsWith("//!"))
    .map((l) => l.replace(/^\/\/! ?/, ""))
    .join("\n")
    .replace(/^```(no_run|ignore)?\s*$/gm, (m, attr) => (attr ? "```rust" : m));
}

export function developerContent(o: DeveloperContentOptions): Plugin {
  const abs = (p: string) => join(o.root, p);
  const guidesDir = dirname(o.index);
  const languages = (o.languages ?? []).filter((l) => existsSync(join(abs(guidesDir), l, basename(o.index))));

  function build(watch: (file: string) => void): Content {
    const read = (p: string) => {
      watch(abs(p));
      return readFileSync(abs(p), "utf8");
    };
    const { files: guideRel, sections } = guidesIn(read(o.index));
    const guideFiles = guideRel.map((f) => `${guidesDir}/${f}`);
    const guideId = (p: string) => p.slice(guidesDir.length + 1).replace(/\.md$/, "");
    const specFiles = readdirSync(abs(o.openapi)).filter((f) => /\.ya?ml$/.test(f)).sort().map((f) => `${o.openapi}/${f}`);
    const stem = (p: string) => basename(p).replace(/\.[^.]+$/, "");

    const targets: Record<string, string> = { [o.index]: "dev:guides", [guidesDir]: "dev:guides", [o.openapi]: "dev:api" };
    for (const s of sections) if (s.id) targets[`${guidesDir}/${s.id}`] = `dev:guides#${s.id}`;
    for (const p of guideFiles) targets[p] = `dev:guide/${guideId(p)}`;
    for (const l of languages) {
      targets[`${guidesDir}/${l}`] = targets[`${guidesDir}/${l}/${basename(o.index)}`] = "dev:guides";
      for (const s of sections) if (s.id) targets[`${guidesDir}/${l}/${s.id}`] = `dev:guides#${s.id}`;
      for (const f of guideRel) targets[`${guidesDir}/${l}/${f}`] = `dev:guide/${f.replace(/\.md$/, "")}`;
    }
    for (const p of specFiles) targets[p] = `dev:api/${stem(p)}`;
    targets[o.permissions] = "dev:authorization";
    targets[o.model] = "dev:authorization";
    for (const [p, href] of Object.entries(o.pages ?? {})) targets[p] = href;
    for (const s of o.sdks) {
      for (const part of s.parts) {
        if (part.section) continue;
        targets[part.file] ??= `dev:sdk/${s.id}`;
        targets[dirname(part.file)] ??= `dev:sdk/${s.id}`;
      }
    }

    const doc = (p: string): Doc => ({ id: guideId(p), section: sectionOf(guideId(p)), source: rewriteLinks(read(p), p, targets) });

    const translation = (l: string): Translation => {
      const from = (f: string) => {
        const p = `${guidesDir}/${l}/${f}`;
        const { source, stale } = readTranslation(read(p), read(`${guidesDir}/${f}`));
        return { source: rewriteLinks(source, p, targets), stale };
      };
      const files = translated(l);
      const orphan = files.find((f) => !guideRel.includes(f));
      if (orphan) throw new Error(`developer content: ${guidesDir}/${l}/${orphan} translates a guide that does not exist`);
      return {
        index: from(basename(o.index)).source,
        sections: translatedSections(l, read, guideRel),
        guides: files.map((f) => ({ id: f.replace(/\.md$/, ""), section: sectionOf(f), ...from(f) })),
      };
    };

    const specs = specFiles.map((p) => {
      const id = stem(p);
      const routes = Object.entries(o.api.routes[id] ?? {}).map(([prefix, base]) => ({ prefix, base }));
      const direct = o.api.proxies.includes(`/api/${id}`) || o.api.previews.includes(id);
      const api: ApiBase = { base: direct ? `/api/${id}` : null, routes };
      try {
        return { id, api, doc: load(read(p), { schema: CORE_SCHEMA }) };
      } catch (e) {
        return { id, api, error: e instanceof Error ? e.message.split("\n")[0]! : String(e) };
      }
    });

    const perms = (load(read(o.permissions), { schema: CORE_SCHEMA }) as { permissions: Record<string, { routes?: string[] }> }).permissions;
    const routes = Object.fromEntries(Object.entries(perms).map(([name, p]) => [name, p.routes ?? []]));

    const sdks = o.sdks.map((s) => ({
      id: s.id,
      source: s.parts
        .map((part) => {
          const raw = read(part.file);
          let md = part.rustdoc ? rustdoc(raw) : part.section ? section(raw, part.section) : raw.replace(/^#\s.*\n/, "");
          md = rewriteLinks(md, part.file, targets);
          return part.heading ? `## ${part.heading}\n\n${shiftHeadings(md, 3)}` : shiftHeadings(md, 2);
        })
        .join("\n\n"),
    }));

    const links = Object.fromEntries(
      Object.entries(o.links).map(([k, p]) => {
        const [path = "", anchor] = p.split("#");
        if (!targets[path]) throw new Error(`developer content: link ${k} names ${path}, which is not bundled`);
        return [k, targets[path] + (anchor ? `#${anchor}` : "")];
      }),
    );

    return {
      index: rewriteLinks(read(o.index), o.index, targets),
      guides: guideFiles.map(doc),
      sections,
      translations: Object.fromEntries(languages.map((l) => [l, translation(l)])),
      specs,
      routes,
      model: read(o.model),
      sdks,
      links,
    };
  }

  function guidesIn(index: string) {
    const files = mdFiles(abs(guidesDir)).filter((f) => `${guidesDir}/${f}` !== o.index && !languages.includes(sectionOf(f)));
    return orderGuides(index, files);
  }

  /** The guides a language has, as paths relative to its folder. */
  const translated = (l: string) => mdFiles(join(abs(guidesDir), l)).filter((f) => f !== basename(o.index));

  /** Section titles from a language's index, whose links to guides not translated yet lead up to the English ones. */
  const translatedSections = (l: string, read: (p: string) => string, files: string[]) =>
    orderGuides(read(`${guidesDir}/${l}/${basename(o.index)}`).replaceAll("](../", "]("), files).sections;

  /** Sections with their guides' ids and titles, for the side navigation. */
  function nav(watch: (file: string) => void): NavSection[] {
    const read = (p: string) => {
      watch(abs(p));
      return readFileSync(abs(p), "utf8");
    };
    const { files, sections } = guidesIn(read(o.index));
    const titleIn = (dir: string, f: string) => firstHeading(read(`${dir}/${f}`)) || basename(f, ".md");
    const other = languages.map((l) => ({ l, has: new Set(translated(l)), sections: new Map(translatedSections(l, read, files).map((s) => [s.id, s.title])) }));
    return sections.map((s) => ({
      ...s,
      titles: Object.fromEntries(other.map((o) => [o.l, o.sections.get(s.id) ?? s.title])),
      guides: files
        .filter((f) => sectionOf(f) === s.id)
        .map((f) => ({ id: f.replace(/\.md$/, ""), title: titleIn(guidesDir, f), titles: Object.fromEntries(other.filter((o) => o.has.has(f)).map((o) => [o.l, titleIn(`${guidesDir}/${o.l}`, f)])) })),
    }));
  }

  return {
    name: "developer-content",
    resolveId: (id) => (id === ID ? RESOLVED : id === NAV_ID ? NAV_RESOLVED : undefined),
    load(id) {
      const watch = (f: string) => existsSync(f) && this.addWatchFile(f);
      if (id === NAV_RESOLVED) {
        return `export default JSON.parse(${JSON.stringify(JSON.stringify(nav(watch)))});`;
      }
      if (id !== RESOLVED) return undefined;
      const content = build(watch);
      return `export default JSON.parse(${JSON.stringify(JSON.stringify(content))});`;
    },
  };
}
