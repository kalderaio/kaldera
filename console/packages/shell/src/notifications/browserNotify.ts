/**
 * Desktop notifications: opt-in, asked for only on the person's click, and used only while the console's tab is in
 * the background (in the page, the bell already shows everything).
 */
import { useEffect, useRef } from "react";
import { useNavigate } from "react-router";
import type { FeedItem } from "./types";

const PREF = "kal.notifications.desktop";

/** unsupported: no Notification API; blocked: the person denied it; off or on: their choice in the console. */
export type DesktopState = "unsupported" | "blocked" | "off" | "on";

export function desktopState(): DesktopState {
  if (typeof Notification === "undefined") return "unsupported";
  if (Notification.permission === "denied") return "blocked";
  let pref: string | null = null;
  try {
    pref = localStorage.getItem(PREF);
  } catch {
    // Optional.
  }
  return pref === "on" && Notification.permission === "granted" ? "on" : "off";
}

function setPref(on: boolean): void {
  try {
    localStorage.setItem(PREF, on ? "on" : "off");
  } catch {
    // Optional.
  }
}

/** Turns desktop notifications on (asking the browser's permission now, during the click) or off. */
export async function toggleDesktop(current: DesktopState): Promise<DesktopState> {
  if (current === "on") {
    setPref(false);
    return desktopState();
  }
  if (typeof Notification === "undefined") return "unsupported";
  const p = Notification.permission === "default" ? await Notification.requestPermission() : Notification.permission;
  setPref(p === "granted");
  return desktopState();
}

/** Items worth a desktop notification while the tab is hidden: alerts at warning or worse, and new incidents. */
export function wantsDesktop(x: FeedItem): boolean {
  return (x.source === "alert" && (x.severity === "critical" || x.severity === "warning")) || x.source === "incident" || x.source === "alarm";
}

/** Items new since the previous feed (by id). The first feed is the baseline and is not announced. */
export function newSince(prev: Set<string> | null, feed: FeedItem[]): FeedItem[] {
  if (prev === null) return [];
  return feed.filter((x) => !prev.has(x.id));
}

/** Announces new alerts and incidents on the desktop while the tab is hidden, if the person turned it on. */
export function useDesktopAnnouncements(feed: FeedItem[], loaded: boolean, enabled: boolean, label: (x: FeedItem) => string): void {
  const known = useRef<Set<string> | null>(null);
  const navigate = useNavigate();
  const labelRef = useRef(label);
  labelRef.current = label;
  useEffect(() => {
    if (!loaded) return;
    const fresh = newSince(known.current, feed);
    known.current = new Set(feed.map((x) => x.id));
    if (!enabled || typeof Notification === "undefined" || Notification.permission !== "granted") return;
    if (document.visibilityState !== "hidden") return;
    for (const x of fresh.filter(wantsDesktop)) {
      try {
        const n = new Notification(labelRef.current(x), { body: x.detail, tag: x.id });
        n.onclick = () => {
          window.focus();
          if (x.href) navigate(x.href);
          n.close();
        };
      } catch {
        // Some browsers allow notifications only from a service worker; the bell still has the item.
      }
    }
  }, [feed, loaded, enabled, navigate]);
}
