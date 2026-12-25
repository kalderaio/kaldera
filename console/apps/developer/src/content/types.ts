/** What the content plugin bundles: the repository's own documentation, contracts and model, as JSON. */

/** A Markdown document. Its relative links are already rewritten to `dev:` hrefs (see links.ts). */
export type Doc = { id: string; source: string; section?: string };

/**
 * A guide in another language, with its English guide's id. `stale` when the English guide has changed since the
 * version the translation was made from.
 */
export type TranslatedDoc = Doc & { stale: boolean };

/** The guides of one language: its index (section titles and one-line descriptions) and the guides translated so far. */
export type Translation = { index: string; sections: Section[]; guides: TranslatedDoc[] };

/** A folder of guides: its id is the folder's name, its title the index heading above its guides. */
export type Section = { id: string; title: string };

/** A title in English and, where translated, in other languages by locale. */
type NavTitle = { id: string; title: string; titles: Record<string, string> };
/** The side navigation's view of the guides: sections in reading order, each with its guides' ids and titles. */
export type NavSection = NavTitle & { guides: NavTitle[] };

/** Which console proxy prefix reaches a spec's paths; `routes` overrides it per path prefix. */
export type ApiBase = { base: string | null; routes: { prefix: string; base: string }[] };

export type SpecFile = { id: string; doc: unknown; error?: undefined } | { id: string; doc?: undefined; error: string };

export type Content = {
  /** The documentation index: what the docs are, and a table of guides per section. */
  index: string;
  /** In reading order: the sections in the index's order, each section's guides in the order it links them. */
  guides: Doc[];
  sections: Section[];
  /** Translations by locale. A guide missing from one is shown in English. */
  translations: Record<string, Translation>;
  specs: (SpecFile & { api: ApiBase })[];
  /** The routes each permission guards, by permission name. */
  routes: Record<string, string[]>;
  /** The authorization model in its DSL. */
  model: string;
  sdks: Doc[];
  /** Named entry points (getting started, building an app, authorization) as `dev:` hrefs. */
  links: Record<string, string>;
};
