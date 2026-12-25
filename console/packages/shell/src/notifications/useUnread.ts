import { useCallback, useEffect, useState } from "react";
import { useMe } from "@kalderaio/sdk";
import { badge, dismiss, isUnread, loadRead, markAllRead, markRead, saveRead, visible, type ReadState } from "./readState";
import type { FeedItem } from "./types";

/** What the signed-in person has read and dismissed, kept per person in this browser, applied to a feed. */
export function useUnread(feed: FeedItem[]) {
  const me = useMe();
  const subject = me.data?.subject ?? "";
  const [read, setRead] = useState<ReadState>(() => loadRead(subject));
  useEffect(() => setRead(loadRead(subject)), [subject]);
  const update = useCallback(
    (f: (s: ReadState) => ReadState) =>
      setRead((s) => {
        const n = f(s);
        saveRead(subject, n);
        return n;
      }),
    [subject],
  );
  return {
    shown: visible(feed, read),
    badge: badge(feed, read),
    isUnread: (x: FeedItem) => isUnread(read, x),
    markRead: (id: string) => update((s) => markRead(s, id)),
    dismiss: (id: string) => update((s) => dismiss(s, id)),
    markAllRead: () => update((s) => ({ ...s, seenAt: markAllRead(feed, Date.now()), read: [] })),
  };
}
