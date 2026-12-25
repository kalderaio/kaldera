/** Summaries of what is held, and the buffers a message can transfer instead of copying. */
import { Segment } from "../pyramid";
import type { FetchResult } from "./types";

export function summary(segments: number, samples: number, list: Segment[]): FetchResult {
  return {
    status: 200,
    segments,
    samples,
    startMs: list.length ? Math.min(...list.map((s) => s.startMs)) : null,
    endMs: list.length ? Math.max(...list.map((s) => s.endMs)) : null,
  };
}

/** Typed arrays and bitmaps in a response, to transfer instead of copy. */
export function transferables(v: unknown): Transferable[] {
  const out: Transferable[] = [];
  const seen = new Set<unknown>();
  const walk = (x: unknown) => {
    if (!x || typeof x !== "object" || seen.has(x)) return;
    seen.add(x);
    if (ArrayBuffer.isView(x)) {
      const shared = typeof SharedArrayBuffer !== "undefined" && x.buffer instanceof SharedArrayBuffer;
      if (!shared && !out.includes(x.buffer as ArrayBuffer)) out.push(x.buffer as ArrayBuffer);
      return;
    }
    if (typeof ImageBitmap !== "undefined" && x instanceof ImageBitmap) {
      out.push(x);
      return;
    }
    for (const k of Object.keys(x as object)) walk((x as Record<string, unknown>)[k]);
  };
  walk(v);
  return out;
}
