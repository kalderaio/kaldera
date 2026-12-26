/** What a document says once its values are in place, and what still stands between it and submission. The server applies the same rules. */
import type { BlockEdit } from "../api/hooks";
import type { Block } from "../api/schemas";

const CODE = /\{([A-Za-z0-9_][A-Za-z0-9_.:-]*)\}/g;

export type Piece = { text: string; missing?: boolean };

/** The text cut at its codes, each replaced by its value; a code without a value stays as written, marked missing. */
export function pieces(text: string, values: Record<string, string>): Piece[] {
  const out: Piece[] = [];
  let at = 0;
  for (const m of text.matchAll(CODE)) {
    if (m.index > at) out.push({ text: text.slice(at, m.index) });
    const v = Object.hasOwn(values, m[1]!) ? values[m[1]!] : undefined;
    out.push(v === undefined ? { text: m[0], missing: true } : { text: v });
    at = m.index + m[0].length;
  }
  if (at < text.length) out.push({ text: text.slice(at) });
  return out;
}

export const missingCodes = (text: string, values: Record<string, string>) => pieces(text, values).filter((p) => p.missing).map((p) => p.text);

export type Todo = { id: string; why: "missing" | "empty" | "confirm" | "picture"; code?: string };

export function todos(blocks: Block[], values: Record<string, string>): Todo[] {
  return blocks.flatMap((b): Todo[] => {
    if (b.skipped) return [];
    const missing = missingCodes(b.text, values);
    if (missing.length) return [{ id: b.id, why: "missing", code: missing[0] }];
    if (b.type === "text" && !b.text.trim()) return [{ id: b.id, why: "empty" }];
    if (b.fill === "confirm" && !b.confirmed) return [{ id: b.id, why: "confirm" }];
    if (b.type === "picture" && !b.picture) return [{ id: b.id, why: "picture" }];
    return [];
  });
}

export type Edits = Record<string, Omit<BlockEdit, "id">>;

export const applyEdits = (blocks: Block[], edits: Edits): Block[] => blocks.map((b) => (edits[b.id] ? { ...b, ...edits[b.id] } : b));

/** Adds an edit, dropping what matches the saved block again. */
export function withEdit(saved: Block, edits: Edits, change: Omit<BlockEdit, "id">): Edits {
  const next = { ...edits[saved.id], ...change };
  const was = { text: saved.text, picture: saved.picture ?? "", confirmed: saved.confirmed ?? false, skipped: saved.skipped ?? false };
  for (const k of Object.keys(next) as (keyof typeof was)[]) if (next[k] === was[k]) delete next[k];
  const { [saved.id]: _, ...rest } = edits;
  return Object.keys(next).length ? { ...rest, [saved.id]: next } : rest;
}
