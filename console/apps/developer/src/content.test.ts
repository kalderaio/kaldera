/** The bundled content itself: every spec parses, and every link between documents lands on a page and a heading. */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import content from "virtual:developer-content";
import nav from "virtual:developer-nav";
import { resolveHref } from "./content/links";
import { prepare } from "./content/useContent";
import { headings, parseMarkdown } from "./markdown/parse";
import { app } from "./index";

const dev = prepare(content);
const repo = join(__dirname, "../../../..");

describe("bundled content", () => {
  it("has guides in sections, every guide titled by its first heading, and every spec parsed", () => {
    expect(dev.guides.length).toBeGreaterThan(20);
    expect(dev.sections.map((s) => s.id)).toEqual(["getting-started", "architecture", "platform", "console", "edge", "operations"]);
    expect(dev.guides.filter((g) => !g.section || g.title === g.id).map((g) => g.id)).toEqual([]);
    expect(content.specs.filter((s) => s.error).map((s) => `${s.id}: ${s.error}`)).toEqual([]);
    expect(dev.services.every((s) => s.operations.length > 0)).toBe(true);
  });

  it("gives the side navigation the same sections and guides, in the same order", () => {
    expect(nav.map((s) => [s.title, s.guides.map((g) => g.id)])).toEqual(dev.sections.map((s) => [s.title, s.guides.map((g) => g.id)]));
    expect(nav.flatMap((s) => s.guides.map((g) => g.title))).toEqual(dev.guides.map((g) => g.title));
  });

  it("has no decisions section", () => {
    expect(Object.keys(content)).not.toContain("decisions");
    expect(app.routes.map((r) => r.path).filter((p) => /decision/.test(p))).toEqual([]);
    expect(JSON.stringify(app.navigation)).not.toMatch(/decision/i);
    expect(dev.guides.filter((g) => /\bADRs?\s+\d{4}/.test(g.source)).map((g) => g.id)).toEqual([]);
  });

  it("names only permissions that exist", () => {
    const unknown = dev.services.flatMap((s) => s.operations.filter((o) => o.permission && /^[\w.]+$/.test(o.permission) && !o.permissions.length).map((o) => `${s.id} ${o.method} ${o.path}: ${o.permission}`));
    expect(unknown).toEqual([]);
  });

  it("every link in the documentation resolves: to a page and a heading that exist, or to a file in the repository", () => {
    const anchors = new Map<string, Set<string>>();
    for (const g of dev.guides) anchors.set(`guides/${g.id}`, new Set(headings(g.blocks).map((h) => h.id)));
    for (const s of dev.services) anchors.set(`api/${s.id}`, new Set());
    for (const s of dev.sdks) anchors.set(`sdks/${s.id}`, new Set(headings(parseMarkdown(s.source)).map((h) => h.id)));
    for (const page of ["api", "sdks", "authorization"]) anchors.set(page, new Set());
    anchors.set("guides", new Set(dev.sections.map((s) => s.id)));
    const broken: string[] = [];
    const docs = [...content.guides.map((d) => [`guides/${d.id}`, d.source]), ...content.sdks.map((d) => [`sdks/${d.id}`, d.source]), ["index", content.index]];
    for (const [from, source] of docs) {
      for (const m of source!.replace(/```[\s\S]*?```/g, "").matchAll(/\]\(((?:dev:|#)[^)\s]+)\)/g)) {
        const r = resolveHref(m[1]!, "");
        if (r.kind === "route") {
          if (!anchors.has(r.page) || (r.anchor && !anchors.get(r.page)!.has(r.anchor))) broken.push(`${from} → ${m[1]}`);
        } else if (r.kind === "anchor" && !anchors.get(from!)?.has(r.id)) broken.push(`${from} → ${m[1]}`);
        else if (r.kind === "file" && m[1]!.startsWith("dev:file/") && !existsSync(join(repo, r.path))) broken.push(`${from} → ${r.path}`);
      }
    }
    expect(broken).toEqual([]);
  });

  it("gives the home page's entry points", () => {
    expect(Object.keys(dev.links).sort()).toEqual(["app", "start"]);
    for (const l of Object.values(dev.links)) expect(resolveHref(l, "").kind).toBe("route");
  });
});
