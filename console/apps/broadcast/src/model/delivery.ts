import type { ChannelKind, Language, RecipientStatus, Stats } from "../api/schemas";

/**
 * Delivery as the mock plays it: every recipient's progress is a pure function of the time since its attempt
 * started, seeded by the broadcast, contact, channel and attempt, so polling shows it advance and a reload shows the
 * same story. Messages leave at the channel's rate; a few fail with the reasons real providers give.
 */

export type Attempt = { start: number; n: number };

export type Entry = {
  id: string;
  contact_id: string;
  display_name: string;
  organisation_name: string;
  channel: ChannelKind;
  address: string;
  language: Language;
  /** Position in the channel's queue: with the rate, when it leaves. */
  index: number;
  attempts: Attempt[];
  fallback_of: ChannelKind | null;
  /** Agency staff are asked to acknowledge; members of the public are not expected to. */
  ack_expected: boolean;
};

export type FailureReason = { code: string; retryable: boolean };

export const FAILURES: Record<ChannelKind, FailureReason[]> = {
  whatsapp: [
    { code: "not_on_whatsapp", retryable: false },
    { code: "undeliverable", retryable: true },
    { code: "rate_limited", retryable: true },
  ],
  email: [
    { code: "mailbox_not_found", retryable: false },
    { code: "mailbox_full", retryable: true },
    { code: "spam_blocked", retryable: false },
  ],
  sms: [
    { code: "unreachable", retryable: true },
    { code: "invalid_number", retryable: false },
    { code: "carrier_rejected", retryable: true },
  ],
  telegram: [
    { code: "bot_blocked", retryable: false },
    { code: "chat_not_found", retryable: false },
  ],
};

const FAIL_RATE: Record<ChannelKind, number> = { whatsapp: 0.08, email: 0.06, sms: 0.07, telegram: 0.1 };
const READ_RATE: Record<ChannelKind, number> = { whatsapp: 0.78, email: 0.46, sms: 0, telegram: 0.64 };

/** FNV-1a, scaled to [0, 1). */
export function unit(key: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0) / 0x100000000;
}

export type Outcome = {
  sendAt: number;
  failAt: number | null;
  deliveredAt: number | null;
  readAt: number | null;
  ackAt: number | null;
  reason: FailureReason | null;
};

/** What one attempt will do, independent of the clock. */
export function outcome(seed: string, e: Pick<Entry, "contact_id" | "channel" | "index" | "ack_expected">, a: Attempt, ratePerMinute: number, requestAck: boolean): Outcome {
  const k = `${seed}|${e.contact_id}|${e.channel}|${a.n}`;
  const rate = Math.max(1, ratePerMinute);
  const position = a.n === 1 ? e.index : e.index % 10;
  const sendAt = a.start + Math.floor((position * 60_000) / rate) + Math.floor(unit(k + "q") * 1500);
  const failP = FAIL_RATE[e.channel] * (a.n > 1 ? 0.35 : 1);
  if (unit(k + "f") < failP) {
    const list = FAILURES[e.channel];
    const reason = list[Math.floor(unit(k + "r") * list.length)]!;
    return { sendAt, failAt: sendAt + 2000 + Math.floor(unit(k + "t") * 20_000), deliveredAt: null, readAt: null, ackAt: null, reason };
  }
  const deliveredAt = sendAt + 1500 + Math.floor(unit(k + "d") * 20_000);
  const readAt = unit(k + "o") < READ_RATE[e.channel] ? deliveredAt + 15_000 + Math.floor(unit(k + "w") * 480_000) : null;
  const seen = readAt ?? (e.channel === "sms" ? deliveredAt : null);
  const ackAt = requestAck && e.ack_expected && seen !== null && unit(k + "a") < 0.62 ? seen + 30_000 + Math.floor(unit(k + "b") * 600_000) : null;
  return { sendAt, failAt: null, deliveredAt, readAt, ackAt, reason: null };
}

export type EntryState = {
  status: RecipientStatus;
  reason: string;
  retryable: boolean;
  attempt: number;
  events: { at: number; status: string; detail: string }[];
  acknowledgedAt: number | null;
  updatedAt: number | null;
  /** When it settles (delivered, failed or cancelled); null while that is still to come. */
  settledAt: number | null;
  /** Visible yet: a fallback appears only once the message it replaces has failed. */
  visible: boolean;
};

export function entryState(seed: string, e: Entry, ratePerMinute: number, requestAck: boolean, cancelledAt: number | null, now: number): EntryState {
  const events: EntryState["events"] = [];
  let last: EntryState | null = null;
  for (const a of e.attempts) {
    const o = outcome(seed, e, a, ratePerMinute, requestAck);
    const push = (at: number | null, status: string, detail = "") => {
      if (at !== null && at <= now) events.push({ at, status, detail });
    };
    push(a.start, "queued", a.n > 1 ? "retry" : e.fallback_of ? "fallback" : "");
    let status: RecipientStatus = "queued";
    let reason = "";
    let retryable = false;
    let settledAt: number | null = null;
    if (cancelledAt !== null && o.sendAt > cancelledAt) {
      push(cancelledAt, "cancelled");
      status = now >= cancelledAt ? "cancelled" : "queued";
      settledAt = cancelledAt;
    } else {
      push(o.sendAt, "sent");
      if (now >= o.sendAt) status = "sent";
      if (o.reason && o.failAt !== null) {
        push(o.failAt, "failed", o.reason.code);
        settledAt = o.failAt;
        if (now >= o.failAt) {
          status = "failed";
          reason = o.reason.code;
          retryable = o.reason.retryable;
        }
      } else {
        push(o.deliveredAt, "delivered");
        push(o.readAt, "read");
        settledAt = o.deliveredAt;
        if (o.deliveredAt !== null && now >= o.deliveredAt) status = "delivered";
        if (o.readAt !== null && now >= o.readAt) status = "read";
      }
    }
    const ackAt = o.ackAt !== null && o.ackAt <= now ? o.ackAt : null;
    if (ackAt !== null) push(ackAt, "acknowledged");
    last = {
      status,
      reason,
      retryable,
      attempt: a.n,
      events: [],
      acknowledgedAt: ackAt,
      updatedAt: null,
      settledAt,
      visible: a.start <= now || e.attempts.length > 1 || (cancelledAt !== null && cancelledAt <= now),
    };
  }
  events.sort((x, y) => x.at - y.at);
  const state = last!;
  state.events = events;
  state.updatedAt = events.length ? events[events.length - 1]!.at : null;
  if (e.fallback_of && e.attempts[0]!.start > now) state.visible = false;
  return state;
}

export const emptyStats = (): Stats => ({ total: 0, queued: 0, sent: 0, delivered: 0, read: 0, failed: 0, cancelled: 0, excluded: 0 });

/** Counts are cumulative like a funnel: a read message also counts as sent and delivered. */
export function addToStats(s: Stats, status: RecipientStatus): void {
  s.total += 1;
  if (status === "queued") s.queued += 1;
  if (status === "sent" || status === "delivered" || status === "read" || status === "failed") s.sent += 1;
  if (status === "delivered" || status === "read") s.delivered += 1;
  if (status === "read") s.read += 1;
  if (status === "failed") s.failed += 1;
  if (status === "cancelled") s.cancelled += 1;
}

export const deliveryRate = (s: Pick<Stats, "delivered" | "total" | "cancelled">) => {
  const denom = s.total - s.cancelled;
  return denom > 0 ? s.delivered / denom : 0;
};
