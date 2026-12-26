/** What a person changed in a report's document, as the server takes it. */
import type { Block } from "../api/schemas";

export type BlockChange = { id: string; type?: Block["type"]; text?: string; show?: string; days?: number; lines?: string[]; width?: number; picture?: string; confirmed?: boolean; skipped?: boolean };
export type DocumentChange = { blocks?: BlockChange[]; order?: string[]; removed?: string[] };

const FIELDS: Required<Pick<Block, "text" | "show" | "days" | "lines" | "width" | "picture" | "confirmed" | "skipped">> = { text: "", show: "", days: 0, lines: [], width: 0, picture: "", confirmed: false, skipped: false };
type Field = keyof typeof FIELDS;

/** The page's blocks with those left out of it put back in their places: a template's block is never lost. */
export function withLeftOut(saved: Block[], onPage: Block[]): Block[] {
  const out = [...onPage];
  const here = new Set(onPage.map((b) => b.id));
  let after = "";
  for (const b of saved) {
    if (!here.has(b.id) && !b.added) out.splice(after ? out.findIndex((x) => x.id === after) + 1 : 0, 0, { ...b, skipped: true });
    if (here.has(b.id) || !b.added) after = b.id;
  }
  return out;
}

/** The change from the saved blocks to these, or null when there is none. */
export function changesFrom(saved: Block[], now: Block[]): DocumentChange | null {
  const was = new Map(saved.map((b) => [b.id, b]));
  const ids = new Set(now.map((b) => b.id));
  const blocks = now.flatMap((b): BlockChange[] => {
    const old = was.get(b.id);
    const diff = (Object.keys(FIELDS) as Field[]).filter((k) => JSON.stringify(b[k] ?? FIELDS[k]) !== JSON.stringify(old?.[k] ?? FIELDS[k]));
    if (old && !diff.length) return [];
    return [{ id: b.id, ...(old ? {} : { type: b.type }), ...Object.fromEntries(diff.map((k) => [k, b[k] ?? FIELDS[k]])) }];
  });
  const removed = saved.filter((b) => b.added && !ids.has(b.id)).map((b) => b.id);
  const order = now.map((b) => b.id);
  const moved = order.join(" ") !== saved.filter((b) => ids.has(b.id)).map((b) => b.id).join(" ");
  if (!blocks.length && !removed.length && !moved) return null;
  return { ...(blocks.length ? { blocks } : {}), ...(moved ? { order } : {}), ...(removed.length ? { removed } : {}) };
}
