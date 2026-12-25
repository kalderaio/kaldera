/** The bundled documents as the app uses them: guides in reading order, grouped by section. */
import { headings, parseMarkdown, plain, summarise, type Block } from "../markdown/parse";
import type { Content, Doc, Section, Translation } from "./types";

export type Guide = {
  /** The language the text is in: English when the reader's language has no translation. */
  lang: string;
  /** A translation whose English guide has changed since. */
  stale: boolean;
  /** The English guide, on a translation. */
  english?: Guide;
  id: string;
  section: string;
  title: string;
  summary: string;
  blurb: string;
  source: string;
  blocks: Block[];
  words: number;
};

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
export function toGuides(docs: Doc[], index: string, lang = "en"): Guide[] {
  const blurbs = guideBlurbs(index);
  return docs.map((d) => {
    const blocks = parseMarkdown(d.source);
    const { title, summary } = summarise(blocks);
    return { lang, stale: false, id: d.id, section: d.section ?? "", title: title || d.id, summary, blurb: blurbs.get(d.id) ?? summary, source: d.source, blocks, words: words(d.source) };
  });
}

/**
 * The guides in a language, English where there is no translation. A translated page keeps the English headings'
 * anchors, so a link to a section works in every language; links written with a translation's own anchors (which work
 * where the files are read directly) are changed to them.
 */
function translate(english: Guide[], t: Translation, lang: string): Guide[] {
  const blurbs = guideBlurbs(t.index);
  const byId = new Map(english.map((g) => [g.id, g]));
  const anchors = new Map<string, Map<string, string>>();
  for (const g of toGuides(t.guides, t.index, lang)) {
    const own = headings(g.blocks);
    const en = headings(byId.get(g.id)?.blocks ?? []);
    if (own.length === en.length && own.every((h, i) => h.level === en[i]!.level)) anchors.set(g.id, new Map(own.map((h, i) => [h.id, en[i]!.id])));
  }
  const docs = t.guides.map((d) => ({
    ...d,
    source: d.source.replace(/\]\((?:dev:guide\/([^)\s#]+))?#([^)\s]+)\)/g, (whole, id: string | undefined, anchor: string) => {
      const to = anchors.get(id ?? d.id)?.get(decodeURIComponent(anchor));
      return to ? `](${id ? `dev:guide/${id}` : ""}#${to})` : whole;
    }),
  }));
  const done = new Map(
    toGuides(docs, t.index, lang).map((g, i) => {
      const ids = anchors.get(g.id);
      if (ids) for (const h of headings(g.blocks)) h.id = ids.get(h.id) ?? h.id;
      return [g.id, { ...g, stale: t.guides[i]!.stale, english: byId.get(g.id) }] as const;
    }),
  );
  return english.map((g) => done.get(g.id) ?? { ...g, blurb: blurbs.get(g.id) ?? g.blurb });
}

export type Library = {
  guides: Guide[];
  /** Sections in reading order, each with its guides. */
  sections: (Section & { guides: Guide[] })[];
  sdks: Doc[];
};

export function toLibrary(c: Pick<Content, "guides" | "sections" | "index" | "sdks"> & Partial<Pick<Content, "translations">>, lang = "en"): Library {
  const english = toGuides(c.guides, c.index);
  const t = lang === "en" ? undefined : c.translations?.[lang];
  const guides = t ? translate(english, t, lang) : english;
  const titles = new Map(t?.sections.map((s) => [s.id, s.title]));
  const sections = c.sections.map((s) => ({ ...s, title: titles.get(s.id) ?? s.title, guides: guides.filter((g) => g.section === s.id) })).filter((s) => s.guides.length);
  return { guides, sections, sdks: c.sdks };
}
