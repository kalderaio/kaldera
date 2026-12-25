import type { RemoteGrant } from "@openkaldera/sdk";
import type { TimelineLane } from "@openkaldera/ui";

export { checkPublicKey, keyName, signInTooOld, sshCommand, type KeyCheck } from "@openkaldera/sdk";

export type GrantState = "active" | "expired" | "revoked";

export function grantState(g: Pick<RemoteGrant, "expires_at" | "revoked_at">, now: number): GrantState {
  if (g.revoked_at) return "revoked";
  return Date.parse(g.expires_at) > now ? "active" : "expired";
}

/** Seconds left of an active grant, and the share of its time still to run (0..1). */
export function timeLeft(g: Pick<RemoteGrant, "issued_at" | "expires_at">, now: number): { seconds: number; fraction: number } {
  const start = Date.parse(g.issued_at);
  const end = Date.parse(g.expires_at);
  const seconds = Math.max(0, (end - now) / 1000);
  const total = Math.max(1, end - start);
  return { seconds, fraction: Math.min(1, Math.max(0, (end - now) / total)) };
}

/** Minutes the grant was asked for: from issue to expiry, rounded to the minute. */
export function grantMinutes(g: Pick<RemoteGrant, "issued_at" | "expires_at">): number {
  return Math.round((Date.parse(g.expires_at) - Date.parse(g.issued_at)) / 60_000);
}

/**
 * One lane per person over the window, newest activity first; each grant is a segment from issue to expiry, or to
 * its revocation (hatched).
 */
export function grantLanes(grants: RemoteGrant[], from: number, describe: (g: RemoteGrant) => string): TimelineLane[] {
  const lanes = new Map<string, TimelineLane & { last: number }>();
  for (const g of grants) {
    const start = Date.parse(g.issued_at);
    const end = g.revoked_at ? Date.parse(g.revoked_at) : Date.parse(g.expires_at);
    if (end < from) continue;
    const lane = lanes.get(g.subject) ?? { key: g.subject, label: g.subject, segments: [], last: 0 };
    lane.segments.push({ start, end, status: g.revoked_at ? "stopped" : "ok", label: describe(g) });
    lane.last = Math.max(lane.last, start);
    lanes.set(g.subject, lane);
  }
  return [...lanes.values()]
    .sort((a, b) => b.last - a.last || a.key.localeCompare(b.key))
    .map(({ key, label, segments }) => ({ key, label, segments: segments.sort((a, b) => a.start - b.start) }));
}

/** Durations offered, in minutes: 15 min to 8 h. */
export const DURATIONS = [15, 30, 60, 120, 240, 480] as const;
