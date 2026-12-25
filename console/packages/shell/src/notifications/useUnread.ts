import { useCallback, useEffect, useState } from "react";
import { useMe } from "@openkaldera/sdk";
import { markBellRead } from "../inbox/api";
import { badge, dismiss, isUnread, loadRead, markAllRead, markRead, READ_CHANGED, readKey, saveRead, visible, type ReadState } from "./readState";
import type { FeedItem } from "./types";

/** What the signed-in person has read and dismissed, kept per person in this browser and passed on to their inbox, applied to a feed. */
export function useUnread(feed: FeedItem[]) {
  const me = useMe();
  const subject = me.data?.subject ?? "";
  const [read, setRead] = useState<ReadState>(() => loadRead(subject));
  useEffect(() => setRead(loadRead(subject)), [subject]);
  // Read in the inbox, or in another tab.
  useEffect(() => {
    const reload = () => setRead(loadRead(subject));
    const onStorage = (e: StorageEvent) => e.key === readKey(subject) && reload();
    window.addEventListener(READ_CHANGED, reload);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener(READ_CHANGED, reload);
      window.removeEventListener("storage", onStorage);
    };
  }, [subject]);
  const update = useCallback(
    (f: (s: ReadState) => ReadState) =>
      setRead((s) => {
        const n = f(s);
        saveRead(subject, n);
        return n;
      }),
    [subject],
  );
  const tellInbox = (items: FeedItem[]) => markBellRead(items.filter((x) => isUnread(read, x)).map((x) => x.id));
  return {
    shown: visible(feed, read),
    badge: badge(feed, read),
    isUnread: (x: FeedItem) => isUnread(read, x),
    markRead: (x: FeedItem) => {
      tellInbox([x]);
      update((s) => markRead(s, x.id));
    },
    dismiss: (x: FeedItem) => {
      tellInbox([x]);
      update((s) => dismiss(s, x.id));
    },
    // Only what the bell showed: the inbox may hold unread items that ended before anyone looked.
    markAllRead: () => {
      tellInbox(feed);
      update((s) => ({ ...s, seenAt: markAllRead(feed, Date.now()), read: [] }));
    },
  };
}
