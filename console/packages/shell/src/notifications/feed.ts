import { SEVERITIES, type FeedItem } from "./types";

/**
 * The whole feed, worst first and then newest first, so a critical alert is never buried under a day of routine
 * items; items without a valid time sort last within their severity.
 */
export function buildFeed(parts: FeedItem[][]): FeedItem[] {
  const t = (x: FeedItem) => (Number.isFinite(x.at) ? x.at : -Infinity);
  return parts.flat().sort((a, b) => SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity) || t(b) - t(a));
}
