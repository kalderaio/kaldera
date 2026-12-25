/** Which catalogue the picker app works in: ?catalogue= first, then the person's last choice, else main. */
import { MAIN, type Catalogue } from "../api/catalogues";
import type { Volcano } from "../api/types";

export const PARAM = "catalogue";

export function storageKey(subject: string | null | undefined): string {
  return `kal.picker.catalogue.${subject || "anonymous"}`;
}

export function readStored(subject: string | null | undefined): string | null {
  try {
    return localStorage.getItem(storageKey(subject));
  } catch {
    return null;
  }
}

export function writeStored(subject: string | null | undefined, id: string): void {
  try {
    if (id === MAIN) localStorage.removeItem(storageKey(subject));
    else localStorage.setItem(storageKey(subject), id);
  } catch {
    // Remembered for this page only.
  }
}

/** A catalogue the caller cannot see (archived, removed, not a member) falls back to main once the list is known. */
export function resolveCatalogue(param: string | null, stored: string | null, known: string[] | null): string {
  const want = param || stored || MAIN;
  if (known && !known.includes(want)) return MAIN;
  return want;
}

/** The search string after switching: the catalogue set (main is the default, so left out); an open event or page dropped. */
export function switchedSearch(search: URLSearchParams, id: string): URLSearchParams {
  const next = new URLSearchParams(search);
  if (id === MAIN) next.delete(PARAM);
  else next.set(PARAM, id);
  next.delete("event");
  next.delete("page");
  return next;
}

/** The volcanoes a catalogue covers; an empty list covers every one. */
export function volcanoesOf(all: Volcano[] | undefined, c: Pick<Catalogue, "volcanoes"> | null): Volcano[] {
  const list = all ?? [];
  if (!c || c.volcanoes.length === 0) return list;
  const inside = list.filter((v) => c.volcanoes.includes(v.id));
  return inside.length ? inside : list;
}
