import type { FeedItem } from "./types";

/**
 * What a person has seen, per person (keyed by their subject) in this browser: everything that began before
 * `seenAt` counts as read ("Mark all read"), plus items opened one by one, minus the items dismissed.
 */
export type ReadState = { seenAt: number; read: string[]; dismissed: string[] };
export const EMPTY_READ: ReadState = { seenAt: 0, read: [], dismissed: [] };
const MAX_IDS = 300;

export function readKey(subject: string): string {
  return `kal.notifications.${subject || "anonymous"}`;
}

export function loadRead(subject: string, storage: Pick<Storage, "getItem"> | undefined = globalThis.localStorage): ReadState {
  try {
    const v = JSON.parse(storage?.getItem(readKey(subject)) ?? "null") as Partial<ReadState> | null;
    if (!v) return EMPTY_READ;
    return {
      seenAt: typeof v.seenAt === "number" ? v.seenAt : 0,
      read: Array.isArray(v.read) ? v.read.filter((x): x is string => typeof x === "string") : [],
      dismissed: Array.isArray(v.dismissed) ? v.dismissed.filter((x): x is string => typeof x === "string") : [],
    };
  } catch {
    return EMPTY_READ;
  }
}

export function saveRead(subject: string, s: ReadState, storage: Pick<Storage, "setItem"> | undefined = globalThis.localStorage): void {
  try {
    storage?.setItem(readKey(subject), JSON.stringify({ seenAt: s.seenAt, read: s.read.slice(-MAX_IDS), dismissed: s.dismissed.slice(-MAX_IDS) }));
  } catch {
    // Storage is optional: without it, read state lasts for the page.
  }
}

/** Fired on window when read state changes outside the bell. */
export const READ_CHANGED = "kal:notifications-read";

/** Changes a person's stored read state from elsewhere in the console (the inbox); the bell picks it up. */
export function changeStoredRead(subject: string, f: (s: ReadState) => ReadState): void {
  saveRead(subject, f(loadRead(subject)));
  window.dispatchEvent(new Event(READ_CHANGED));
}

export const isUnread = (s: ReadState, x: FeedItem): boolean => !s.read.includes(x.id) && !(Number.isFinite(x.at) && x.at <= s.seenAt);

export function visible(feed: FeedItem[], s: ReadState): FeedItem[] {
  return feed.filter((x) => !s.dismissed.includes(x.id));
}

export function markAllRead(feed: FeedItem[], now: number): ReadState["seenAt"] {
  return Math.max(now, ...feed.map((x) => (Number.isFinite(x.at) ? x.at : 0)));
}

export function markRead(s: ReadState, id: string): ReadState {
  return s.read.includes(id) ? s : { ...s, read: [...s.read, id] };
}

/** Undoes markRead. An item older than the last "Mark all read" stays read in the bell. */
export function markUnread(s: ReadState, id: string): ReadState {
  return s.read.includes(id) ? { ...s, read: s.read.filter((x) => x !== id) } : s;
}

export function dismiss(s: ReadState, id: string): ReadState {
  return s.dismissed.includes(id) ? s : { ...s, dismissed: [...s.dismissed, id], read: s.read.includes(id) ? s.read : [...s.read, id] };
}

/** The badge: how many unread, and whether any of them is critical or a fault (the badge is then red). */
export function badge(feed: FeedItem[], s: ReadState): { count: number; urgent: boolean } {
  const unread = visible(feed, s).filter((x) => isUnread(s, x));
  return { count: unread.length, urgent: unread.some((x) => x.severity === "critical" || x.severity === "error") };
}
