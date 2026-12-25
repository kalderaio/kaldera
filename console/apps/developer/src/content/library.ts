/** The bundled documents as the app uses them: guides in reading order, grouped by section. */
import { parseMarkdown, plain, summarise, type Block } from "../markdown/parse";
import type { Content, Doc, Section } from "./types";

export type Guide = { id: string; section: string; title: string; summary: string; blurb: string; source: string; blocks: Block[]; words: number };

const words = (s: string) => s.split(/\s+/).filter(Boolean).length;

/** The index's tables of guides: guide id → its one-line description. */
export function guideBlurbs(index: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const line of index.split("\n")) {
    const m = /^\|\s*\[[^\]]*\]\(dev:guide\/([^)#]+)\)\s*\|\s*(.*?)\s*\|\s*$/.exec(line);
    if (m) out.set(m[1]!, plain(m[2]!));
  }
  return out;
}

/** Guides in the order given (the content plugin's reading order); a guide's title is its first heading. */
export function toGuides(docs: Doc[], index: string): Guide[] {
  const blurbs = guideBlurbs(index);
  return docs.map((d) => {
    const blocks = parseMarkdown(d.source);
    const { title, summary } = summarise(blocks);
    return { id: d.id, section: d.section ?? "", title: title || d.id, summary, blurb: blurbs.get(d.id) ?? summary, source: d.source, blocks, words: words(d.source) };
  });
}

export type Library = {
  guides: Guide[];
  /** Sections in reading order, each with its guides. */
  sections: (Section & { guides: Guide[] })[];
  sdks: Doc[];
};

export function toLibrary(c: Pick<Content, "guides" | "sections" | "index" | "sdks">): Library {
  const guides = toGuides(c.guides, c.index);
  const sections = c.sections.map((s) => ({ ...s, guides: guides.filter((g) => g.section === s.id) })).filter((s) => s.guides.length);
  return { guides, sections, sdks: c.sdks };
}
