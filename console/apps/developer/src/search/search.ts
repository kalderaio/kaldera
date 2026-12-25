/** One search over the guides (and their sections), endpoints of every service and permissions. */
import type { Library } from "../content/library";
import { headings, plain } from "../markdown/parse";
import type { Service } from "../api/openapi";
import { shortTitle } from "../api/openapi";
import type { PermissionRow } from "../authz/model";

export type HitKind = "guide" | "section" | "endpoint" | "permission";
export type Entry = {
  kind: HitKind;
  title: string;
  /** Where it is: the guide of a section, the service of an endpoint. */
  context: string;
  /** Route under the app's base path. */
  to: string;
  method?: string;
  summary?: string;
  /** What is searched besides the title. */
  text: string;
};

export function buildIndex(lib: Library, services: Service[], permissions: PermissionRow[]): Entry[] {
  const out: Entry[] = [];
  const sectionTitle = new Map(lib.sections.map((s) => [s.id, s.title]));
  for (const g of lib.guides) {
    out.push({ kind: "guide", title: g.title, context: sectionTitle.get(g.section) ?? "", to: `guides/${g.id}`, text: `${g.blurb} ${g.summary} ${g.english?.title ?? ""}` });
    for (const h of headings(g.blocks)) if (h.level >= 2 && h.level <= 3) out.push({ kind: "section", title: plain(h.text), context: g.title, to: `guides/${g.id}#${h.id}`, text: "" });
  }
  for (const s of services) {
    for (const op of s.operations) {
      out.push({
        kind: "endpoint",
        title: op.path,
        method: op.method.toUpperCase(),
        summary: op.summary,
        context: shortTitle(s.title),
        to: `api/${s.id}?op=${encodeURIComponent(op.key)}`,
        text: `${op.summary} ${op.operationId ?? ""} ${op.permission ?? ""} ${op.group} ${s.id}`,
      });
    }
  }
  for (const p of permissions) out.push({ kind: "permission", title: p.name, context: p.relation && p.type ? `${p.relation} · ${p.type}` : "", to: `authorization?tab=permissions&q=${encodeURIComponent(p.name)}`, text: p.routes.join(" ") });
  return out;
}

const KIND_WEIGHT: Record<HitKind, number> = { guide: 6, endpoint: 3, permission: 3, section: 2 };

/**
 * Entries matching every word of the query, best first: a title that is or starts with the query, then a title
 * containing it, then the rest; a path query ("/v1/events") matches endpoint paths by prefix.
 */
export function search(index: Entry[], query: string, limit = 50): Entry[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const words = q.split(/\s+/);
  const scored: { e: Entry; score: number }[] = [];
  for (const e of index) {
    const title = e.title.toLowerCase();
    const hay = `${title} ${e.method ?? ""} ${e.context} ${e.text}`.toLowerCase();
    if (!words.every((w) => hay.includes(w))) continue;
    let score = KIND_WEIGHT[e.kind];
    if (title === q) score += 100;
    else if (title.startsWith(q)) score += 60;
    else if (title.includes(q)) score += 30;
    else if (words.every((w) => title.includes(w))) score += 15;
    if (q.startsWith("/") && e.kind === "endpoint" && title.startsWith(q)) score += 20 - Math.min(10, title.length - q.length) / 2;
    scored.push({ e, score });
  }
  return scored.sort((a, b) => b.score - a.score || a.e.title.localeCompare(b.e.title)).slice(0, limit).map((s) => s.e);
}
