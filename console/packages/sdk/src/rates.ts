/**
 * Rates from cumulative counters, computed from successive polls while the page is open (trends the
 * APIs do not keep).
 */
export type Poll = { at: number; counters: Record<string, number> };
export const RATE_WINDOW_MS = 15 * 60_000;

/** Adds a poll (ignoring a repeat of the same report) and drops polls older than the window. */
export function appendPoll(history: Poll[], poll: Poll, windowMs = RATE_WINDOW_MS): Poll[] {
  const last = history[history.length - 1];
  const next = last && last.at === poll.at ? history : [...history, poll];
  return next.filter((p) => p.at >= poll.at - windowMs);
}

/**
 * Per-second rate of a counter between successive polls. A counter that went down means the gateway restarted
 * (counters start again at 0), so that interval counts the new value only. null for an interval with no time.
 */
export function rates(history: Poll[], counter: string): { at: number; perSecond: number | null }[] {
  const out: { at: number; perSecond: number | null }[] = [];
  for (let i = 1; i < history.length; i++) {
    const a = history[i - 1]!;
    const b = history[i]!;
    const dt = (b.at - a.at) / 1000;
    const va = a.counters[counter];
    const vb = b.counters[counter];
    if (!(dt > 0) || va === undefined || vb === undefined) {
      out.push({ at: b.at, perSecond: null });
      continue;
    }
    const delta = vb >= va ? vb - va : vb;
    out.push({ at: b.at, perSecond: delta / dt });
  }
  return out;
}

/** True when the history saw a restart (a counter going down) — shown as a note on the sparkline. */
export function sawRestart(history: Poll[]): boolean {
  for (let i = 1; i < history.length; i++) {
    const a = history[i - 1]!.counters;
    const b = history[i]!.counters;
    if (Object.keys(b).some((k) => a[k] !== undefined && b[k]! < a[k]!)) return true;
  }
  return false;
}

