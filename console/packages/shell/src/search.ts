import { categoryLabel, type AppSummary } from "@openkaldera/app-sdk";

/** Text an item can be found by. Weight (0 to 1) says how much a match there counts; `loose` also allows typos. */
export type SearchField = { text: string; weight: number; loose?: boolean };

/** Lower case, without accents. */
const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
const words = (s: string) => s.split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/** Whether a and b differ by at most `max` edits; swapping two neighbouring letters is one edit. */
function within(a: string, b: string, max: number): boolean {
  if (Math.abs(a.length - b.length) > max) return false;
  let before: number[] = [];
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      const same = a[i - 1] === b[j - 1];
      let d = Math.min(prev[j]! + 1, row[j - 1]! + 1, prev[j - 1]! + (same ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d = Math.min(d, before[j - 2]! + 1);
      row.push(d);
    }
    before = prev;
    prev = row;
  }
  return prev[b.length]! <= max;
}

function direct(text: string, term: string): number {
  if (text === term) return 100;
  if (text.startsWith(term)) return 90;
  const ws = words(text);
  if (ws.includes(term)) return 85;
  if (ws.some((w) => w.startsWith(term))) return 80;
  return text.includes(term) ? 50 : 0;
}

/** A misspelt word, or the misspelt start of a longer one. Words under four letters are too short to guess. */
function similar(text: string, term: string): number {
  if (term.length < 4) return 0;
  const max = term.length >= 8 ? 2 : 1;
  return words(text).some((w) => w.length >= 4 && (within(term, w, max) || (w.length > term.length && within(term, w.slice(0, term.length), max)))) ? 40 : 0;
}

/**
 * Ranks items for a query, best first; equal scores keep their order. Every word of the query must match one of an
 * item's fields. Typos are considered only when nothing matches as typed. An empty query returns nothing.
 */
export function rank<T>(items: readonly T[], query: string, fieldsOf: (item: T) => SearchField[]): T[] {
  const phrase = fold(query.trim());
  const terms = words(phrase);
  if (terms.length === 0) return [];
  const folded = items.map((item) => ({ item, fields: fieldsOf(item).map((f) => ({ ...f, text: fold(f.text) })) }));
  const run = (match: (text: string, term: string) => number, loose: boolean) => {
    const scored: { item: T; score: number }[] = [];
    for (const { item, fields } of folded) {
      const used = loose ? fields.filter((f) => f.loose) : fields;
      const best = (term: string) => Math.max(0, ...used.map((f) => match(f.text, term) * f.weight));
      const each = terms.map(best);
      if (each.some((s) => s === 0)) continue;
      // The whole phrase in one field beats its words spread over several.
      scored.push({ item, score: each.reduce((a, b) => a + b, 0) / each.length + (terms.length > 1 && !loose ? best(phrase) : 0) });
    }
    return scored.sort((a, b) => b.score - a.score).map((s) => s.item);
  };
  const found = run(direct, false);
  return found.length > 0 ? found : run((text, term) => Math.max(direct(text, term), similar(text, term)), true);
}

/** What an app is found by: its name first, then its id and keywords, its category and its description. */
export function appFields(app: AppSummary): SearchField[] {
  return [
    { text: app.name, weight: 1, loose: true },
    { text: app.id, weight: 0.6, loose: true },
    // Apps list their most telling keywords first, so an earlier one counts slightly more.
    ...app.keywords.map((k, i) => ({ text: k, weight: 0.5 - 0.005 * Math.min(i, 20), loose: true })),
    { text: categoryLabel(app.category), weight: 0.3 },
    { text: app.description, weight: 0.2 },
  ];
}

/** Ranks apps for the Services menu search. An empty query returns nothing: the menu then shows the categories. */
export function searchApps(apps: AppSummary[], query: string): AppSummary[] {
  return rank([...apps].sort((a, b) => a.name.localeCompare(b.name)), query, appFields);
}
