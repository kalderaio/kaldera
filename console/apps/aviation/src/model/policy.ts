/**
 * When the next notice is due. A change of colour code always needs a notice (issuing one is how the code changes);
 * between changes the policy re-issues on a schedule per code, more often while an eruption goes on, and by the
 * time a notice promised in its NXT NOTICE element.
 */
import type { Activity, CodeOrNil } from "./vona";

export type ReissuePolicy = {
  /** Days between notices while YELLOW; null for none. */
  yellow_days: number | null;
  orange_days: number | null;
  red_hours: number | null;
  /** Hours between notices while the last one reported an eruption going on; null for none. */
  eruption_hours: number | null;
  /** Hold the time promised in "WILL BE ISSUED BY". */
  honour_next_by: boolean;
};

/** The ICAO minimum update frequency: YELLOW at least every 14 days, ORANGE every 7, RED every day. */
export const ICAO_MINIMUM: ReissuePolicy = { yellow_days: 14, orange_days: 7, red_hours: 24, eruption_hours: null, honour_next_by: true };

export type DueReason = "interval" | "eruption" | "next_by";
export type DueState = "none" | "ok" | "soon" | "overdue";
export type Due = { state: DueState; due_at: string | null; reason: DueReason | null };

export type LastNotice = { sent_at: string; current_code: CodeOrNil; activity: Activity; next_kind: "conditional" | "by"; next_at: string | null };

const H = 3_600_000;

export function intervalMs(code: CodeOrNil, p: ReissuePolicy): number | null {
  if (code === "yellow" && p.yellow_days) return p.yellow_days * 24 * H;
  if (code === "orange" && p.orange_days) return p.orange_days * 24 * H;
  if (code === "red" && p.red_hours) return p.red_hours * H;
  return null;
}

/** Longer than the ICAO minimum for that code (the policy may be stricter, never looser). */
export function looserThanIcao(p: ReissuePolicy): ("yellow" | "orange" | "red")[] {
  const out: ("yellow" | "orange" | "red")[] = [];
  if (p.yellow_days === null || p.yellow_days > 14) out.push("yellow");
  if (p.orange_days === null || p.orange_days > 7) out.push("orange");
  if (p.red_hours === null || p.red_hours > 24) out.push("red");
  return out;
}

export function due(last: LastNotice | null, p: ReissuePolicy, now: number): Due {
  if (!last) return { state: "none", due_at: null, reason: null };
  const sent = Date.parse(last.sent_at);
  const cands: { at: number; reason: DueReason; span: number }[] = [];
  const iv = intervalMs(last.current_code, p);
  if (iv) cands.push({ at: sent + iv, reason: "interval", span: iv });
  if (p.eruption_hours && last.activity === "eruption_ongoing") cands.push({ at: sent + p.eruption_hours * H, reason: "eruption", span: p.eruption_hours * H });
  if (p.honour_next_by && last.next_kind === "by" && last.next_at) {
    const at = Date.parse(last.next_at);
    cands.push({ at, reason: "next_by", span: Math.max(H, at - sent) });
  }
  if (cands.length === 0) return { state: "ok", due_at: null, reason: null };
  const first = cands.reduce((a, b) => (b.at < a.at ? b : a));
  const warnBefore = Math.min(24 * H, first.span * 0.25);
  const state: DueState = now >= first.at ? "overdue" : now >= first.at - warnBefore ? "soon" : "ok";
  return { state, due_at: new Date(first.at).toISOString(), reason: first.reason };
}
