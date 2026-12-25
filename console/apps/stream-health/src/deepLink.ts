/** The archive serves at most 31 days per request. */
export const MAX_WINDOW_MS = 31 * 86_400_000;

/** The listed stream a link's sid names, with or without its "FDSN:" prefix. */
export function linkedSid(sids: string[], sid: string | null): string | null {
  if (!sid) return null;
  return sids.find((s) => s === sid || s === `FDSN:${sid}`) ?? null;
}

/** A link's start and end (RFC 3339), its end kept and its length cut to the archive's limit. null when bad or reversed. */
export function linkedWindow(params: URLSearchParams): { start: Date; end: Date } | null {
  const start = Date.parse(params.get("start") ?? "");
  const end = Date.parse(params.get("end") ?? "");
  if (!(start < end)) return null;
  return { start: new Date(Math.max(start, end - MAX_WINDOW_MS)), end: new Date(end) };
}
