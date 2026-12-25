const DAY = 86_400_000;
/** The shortest window the pages draw (as in parseRange). */
const MIN_DAYS = 7;
const WINDOW = ["range", "from", "to"];
const isoDay = (t: number) => new Date(t).toISOString().slice(0, 10);

/**
 * A link's start and end (RFC 3339) as the workspace's own from and to (whole UTC days, to inclusive): widened to
 * a week when shorter, cut at now. The link's names are dropped; a bad or reversed window is dropped for the
 * default. null when the address has no start or end, or already names a window of its own.
 */
export function linkWindow(params: URLSearchParams, now: number): URLSearchParams | null {
  if (!params.has("start") && !params.has("end")) return null;
  const next = new URLSearchParams(params);
  next.delete("start");
  next.delete("end");
  if (WINDOW.some((k) => params.get(k))) return next;
  const start = Date.parse(params.get("start") ?? "");
  const end = Math.min(Date.parse(params.get("end") ?? ""), now);
  if (!(start < end)) return next;
  const last = Math.floor((end - 1) / DAY) * DAY;
  next.set("from", isoDay(Math.min(Math.floor(start / DAY) * DAY, last - (MIN_DAYS - 1) * DAY)));
  next.set("to", isoDay(last));
  return next;
}
