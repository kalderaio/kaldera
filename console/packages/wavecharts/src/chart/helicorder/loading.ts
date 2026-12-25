/** Rows from envelope tiles: which rows are missing, contiguous runs fetched newest first, final and partial
 * rows, and following the clock across a row boundary. */
import { FINAL_AFTER_MS } from "../../engine";
import { helicorderRows, rowStart, type HelicorderRow } from "../../time";
import type { Helicorder } from "./Helicorder";
import { columnCount } from "./layout";
import { CONCURRENCY, FIRST_RUN_ROWS, RUN_ROWS, bucketFor } from "./options";

export function refreshRows(c: Helicorder): void {
  const end = c.o.end ?? Date.now();
  c.rows = helicorderRows(end, c.o.durationMs, c.o.intervalMs, c.opts.timeZone);
  const b = bucketFor(c.o.intervalMs, columnCount(c));
  if (b !== c.bucket) {
    c.bucket = b;
    c.rowState.clear();
  }
  if (c.rows.length) c.events.emit("rows", { first: c.rows[0]!.start, last: c.rows[c.rows.length - 1]!.end });
  enqueue(c);
  c.schedule(true);
}

/** Each second: follow the clock across a row boundary; finalise rows the archive has completed. */
export function tick(c: Helicorder): void {
  if (c.disposed || c.o.end !== null || !c.rows.length) return;
  const now = Date.now();
  const last = c.rows[c.rows.length - 1]!;
  if (rowStart(now, c.o.intervalMs, c.opts.timeZone) !== last.start) {
    refreshRows(c);
    return;
  }
  let again = false;
  for (const r of c.rows) {
    const st = c.rowState.get(stateKey(c, r));
    if (st?.status === "partial" && r.end + FINAL_AFTER_MS < now) {
      c.rowState.delete(stateKey(c, r));
      again = true;
    }
  }
  if (again) enqueue(c);
  c.schedule(); // the "now" mark moves
}

export function stateKey(c: Helicorder, r: HelicorderRow): string {
  return `${heliKey(c)}|${r.start}`;
}

export function enqueue(c: Helicorder): void {
  if (!c.stream) return;
  const key = heliKey(c)!;
  // Newest rows first: the operator looks at the bottom of the drum first.
  const need = [...c.rows].reverse().filter((r) => !c.rowState.has(stateKey(c, r)));
  if (!need.length) return;
  const client = c.opts.client;
  const unchecked = client.cacheEnabled ? need.filter((r) => !c.cacheChecked.has(stateKey(c, r))) : [];
  if (unchecked.length) {
    // The cache answers in a few milliseconds: rows it holds are drawn before any request is made, and rows it
    // holds as final are never requested at all.
    const at = Date.now();
    for (const r of unchecked) {
      c.cacheChecked.add(stateKey(c, r));
      c.rowState.set(stateKey(c, r), { status: "loading", at });
    }
    client.cachedRows(key, runGroup(c), unchecked.map((r) => ({ start: r.start, end: r.end }))).then(
      (hits) => {
        if (c.disposed || key !== heliKey(c)) return;
        hits.forEach((h, i) => {
          const sk = stateKey(c, unchecked[i]!);
          if (h === "final") c.rowState.set(sk, { status: "final", at });
          else c.rowState.delete(sk);
        });
        if (hits.some((h) => h !== "none")) c.schedule(true);
        enqueue(c);
      },
      () => {
        for (const r of unchecked) c.rowState.delete(stateKey(c, r));
        enqueue(c);
      },
    );
  }
  c.queue = need.filter((r) => !c.rowState.has(stateKey(c, r)));
  pump(c);
}

export function pump(c: Helicorder): void {
  while (c.active < CONCURRENCY && c.queue.length) {
    const first = c.queue.shift()!;
    const key = heliKey(c);
    const stream = c.stream;
    if (!key || !stream) return;
    if (c.rowState.has(stateKey(c, first))) continue;
    // A run of contiguous rows, newest first in the queue, fetched as one envelope.
    const run = [first];
    const max = c.requests === 0 ? FIRST_RUN_ROWS : RUN_ROWS;
    while (run.length < max && c.queue.length) {
      const next = c.queue[0]!;
      if (next.end !== run[run.length - 1]!.start || c.rowState.has(stateKey(c, next))) break;
      run.push(c.queue.shift()!);
    }
    const rows = run.reverse();
    const now = Date.now();
    const end = Math.min(rows[rows.length - 1]!.end, Math.ceil((now + 1000) / c.bucket) * c.bucket);
    if (end <= rows[0]!.start) {
      for (const r of rows) c.rowState.set(stateKey(c, r), { status: "partial", at: now });
      continue;
    }
    for (const r of rows) c.rowState.set(stateKey(c, r), { status: "loading", at: now });
    c.requests++;
    c.active++;
    if (c.active === 1) c.events.emit("loading", true);
    c.opts.client
      .fetchRows(key, runGroup(c), stream.sid, rows.map((r) => ({ start: r.start, end: r.end })), end, c.bucket, c.o.filter ?? undefined)
      .then(
        (finals) => {
          rows.forEach((r, i) => c.rowState.set(stateKey(c, r), { status: finals[i] ? "final" : "partial", at: now }));
          c.events.emit("error", null);
        },
        (e: unknown) => {
          for (const r of rows) c.rowState.delete(stateKey(c, r));
          c.events.emit("error", e instanceof Error ? e.message : String(e));
        },
      )
      .finally(() => {
        c.active--;
        if (c.active === 0) c.events.emit("loading", false);
        if (!c.disposed) {
          c.schedule(true);
          pump(c);
          if (c.active === 0 && !c.queue.length) markOnce(c, "wavecharts:heli:complete");
        }
      });
  }
}

/** A performance mark, once per chart (the console's load budgets). */
export function markOnce(c: Helicorder, name: string): void {
  if (c.marked.has(name)) return;
  c.marked.add(name);
  try {
    performance.mark(name);
  } catch {
    /* no performance timeline */
  }
}

export function heliKey(c: Helicorder): string | null {
  if (!c.stream) return null;
  return `heli|${c.stream.sid}|${c.bucket}|${c.o.filter ?? ""}`;
}

export function runGroup(c: Helicorder): string {
  return `env|${c.stream?.sid ?? ""}|${c.bucket}|${c.o.filter ?? ""}`;
}
