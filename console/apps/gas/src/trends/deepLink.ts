const DAY = 86_400_000;

/**
 * The span the page shows, from its own ?days= (one of choices), else from a link's start and end (RFC 3339): the
 * trends always end today, so the shortest choice reaching back to start, at most the longest. null for the default.
 */
export function linkedDays(params: URLSearchParams, now: number, choices: readonly number[]): number | null {
  const own = choices.find((d) => String(d) === params.get("days"));
  if (own) return own;
  const start = Date.parse(params.get("start") ?? "");
  const end = Date.parse(params.get("end") ?? "");
  if (!(start < end) || start > now) return null;
  const need = Math.ceil((now - start) / DAY);
  return choices.find((d) => d >= need) ?? Math.max(...choices);
}
