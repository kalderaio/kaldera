/** Realtime samples folded into the helicorder's newest envelope buckets, filtered causally. */
import { CausalFilter, filterKey, parseFilter } from "../filter";
import { Segment } from "../pyramid";
import type { WaveEngine } from "./WaveEngine";

/**
 * Folds realtime samples into envelope buckets of `bucketMs` under `key` (the helicorder's newest row), after
 * the same filter the server applied to the stored envelope, run causally with kept state. Min and max merge
 * idempotently, so samples the archive already covers do no harm.
 */
export function appendLive(c: WaveEngine, key: string, startMs: number, rate: number, samples: Float32Array, filter: string | undefined, bucketMs: number): void {
  const x = Float64Array.from(samples);
  const f = parseFilter(filter);
  if (f) {
    const fk = filterKey(f);
    let cf = c.live.get(key);
    if (!cf || c.liveKeyFilter.get(key) !== `${fk}@${rate}`) {
      try {
        cf = new CausalFilter(c.sos(f, rate));
      } catch {
        return; // a corner above c stream's Nyquist: nothing sensible to draw
      }
      c.live.set(key, cf);
      c.liveKeyFilter.set(key, `${fk}@${rate}`);
    }
    cf.process(x);
  }
  const list = c.data.get(key) ?? [];
  let seg = [...list].reverse().find((s) => c.liveSegs.has(s));
  const step = 1000 / rate;
  for (let i = 0; i < x.length; i++) {
    const t = startMs + i * step;
    const b = Math.floor(t / bucketMs);
    const v = x[i]!;
    if (!seg || b < Math.round(seg.startMs / bucketMs)) {
      if (seg) continue; // older than the live run (a late backfill); the archive envelope covers it
      seg = new Segment({ startMs: b * bucketMs, stepMs: bucketMs, min: new Float32Array([v]), max: new Float32Array([v]) });
      c.liveSegs.add(seg);
      list.push(seg);
      continue;
    }
    const idx = b - Math.round(seg.startMs / bucketMs);
    if (idx < seg.length - 1) {
      // Before the newest bucket: rare (out-of-order records); widen that bucket only if it is the newest.
      continue;
    }
    if (idx === seg.length - 1) {
      seg.widenLast(v, v);
      continue;
    }
    while (seg.length < idx) seg.push(Infinity, -Infinity); // a gap in the live feed stays empty
    seg.push(v, v);
  }
  list.sort((a, b) => a.startMs - b.startMs);
  c.data.set(key, list);
}

export function isLive(c: WaveEngine, _key: string, s: Segment): boolean {
  return c.liveSegs.has(s);
}
