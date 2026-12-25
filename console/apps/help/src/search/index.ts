/**
 * A small full-text index over everything in the help centre, built in the browser: every word of the query must
 * appear (as a word start) in an entry's title, keywords or body; title matches rank first. Accents and case are
 * ignored, so "guguran" and "Guguran" match alike.
 */
export type EntryKind = "guide" | "event" | "runbook" | "term" | "app";

export type Entry = { kind: EntryKind; id: string; title: string; body: string; keywords?: string; path: string };

export type Hit = { entry: Entry; score: number; snippet: string };

export function normalise(s: string): string {
  return s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

function words(q: string): string[] {
  return normalise(q)
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length > 0);
}

/** Whether `w` starts a word in `text` (both normalised). */
function startsWord(text: string, w: string): number {
  let i = text.indexOf(w);
  while (i >= 0) {
    if (i === 0 || !/[\p{L}\p{N}]/u.test(text[i - 1]!)) return i;
    i = text.indexOf(w, i + 1);
  }
  return -1;
}

export function search(entries: readonly Entry[], q: string, limit = 30): Hit[] {
  const ws = words(q);
  if (ws.length === 0) return [];
  const hits: Hit[] = [];
  for (const e of entries) {
    const title = normalise(e.title);
    const keys = normalise(e.keywords ?? "");
    const body = normalise(e.body);
    let score = 0;
    let at = -1;
    let ok = true;
    for (const w of ws) {
      if (startsWord(title, w) >= 0) score += title === w ? 12 : 6;
      else if (startsWord(keys, w) >= 0) score += 4;
      else {
        const i = startsWord(body, w);
        if (i < 0) {
          ok = false;
          break;
        }
        score += 1;
        if (at < 0) at = i;
      }
    }
    if (!ok) continue;
    hits.push({ entry: e, score, snippet: at < 0 ? e.body.slice(0, 140) : snippetAt(e.body, at) });
  }
  return hits.sort((a, b) => b.score - a.score || a.entry.title.localeCompare(b.entry.title)).slice(0, limit);
}

/** About 140 characters of the body around a match (normalising keeps lengths for the scripts used here). */
function snippetAt(body: string, at: number): string {
  const start = Math.max(0, at - 50);
  const end = Math.min(body.length, at + 90);
  return `${start > 0 ? "…" : ""}${body.slice(start, end).replace(/\s+/g, " ").trim()}${end < body.length ? "…" : ""}`;
}
