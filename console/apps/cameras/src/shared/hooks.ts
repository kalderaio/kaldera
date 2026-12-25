import { useCallback, useEffect, useMemo, useState, type RefObject } from "react";
import { useLiveFeeds, useMediaStreams } from "@openkaldera/sdk";
import { useNetwork } from "@openkaldera/registry";
import { camerasOf } from "../cams";

/** Live feeds and recorded streams as one list; either service may be missing, the other still shows. */
export function useCams() {
  const feeds = useLiveFeeds();
  const streams = useMediaStreams();
  const net = useNetwork();
  const cams = useMemo(() => camerasOf(feeds.data?.feeds ?? [], streams.data ?? [], net.data?.sites ?? null), [feeds.data, streams.data, net.data]);
  return {
    cams,
    feeds,
    streams,
    net,
    pending: feeds.isPending || streams.isPending,
    error: feeds.isError && streams.isError ? streams.error : null,
    relayDown: !!feeds.data && feeds.data.relay !== "ok",
    retry: () => {
      void feeds.refetch();
      void streams.refetch();
    },
  };
}

export function readStored(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function writeStored(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Storage can be full or blocked; the choice then lasts for this visit.
  }
}

export function useStoredFlag(key: string, initial: boolean): [boolean, (v: boolean) => void] {
  const [v, setV] = useState(() => {
    const s = readStored(key);
    return s === null ? initial : s === "1";
  });
  const set = useCallback(
    (next: boolean) => {
      setV(next);
      writeStored(key, next ? "1" : "0");
    },
    [key],
  );
  return [v, set];
}

/** Whether the screen is at least `px` wide; true where media queries are not available. */
export function useWide(px = 1024): boolean {
  const query = `(min-width: ${px}px)`;
  const get = () => (typeof window.matchMedia === "function" ? window.matchMedia(query).matches : true);
  const [wide, setWide] = useState(get);
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const m = window.matchMedia(query);
    const on = () => setWide(m.matches);
    on();
    m.addEventListener?.("change", on);
    return () => m.removeEventListener?.("change", on);
  }, [query]);
  return wide;
}

/** Whether the element is on screen and the tab is visible; true where IntersectionObserver is missing. */
export function useOnScreen(ref: RefObject<Element | null>): boolean {
  const [inView, setInView] = useState(true);
  const [visible, setVisible] = useState(() => typeof document === "undefined" || document.visibilityState !== "hidden");
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(([e]) => setInView(!!e?.isIntersecting));
    io.observe(el);
    return () => io.disconnect();
  }, [ref]);
  useEffect(() => {
    const on = () => setVisible(document.visibilityState !== "hidden");
    document.addEventListener("visibilitychange", on);
    return () => document.removeEventListener("visibilitychange", on);
  }, []);
  return inView && visible;
}

/** The Fullscreen API on one element. */
export function useFullscreen(ref: RefObject<HTMLElement | null>) {
  const [on, setOn] = useState(false);
  useEffect(() => {
    const sync = () => setOn(!!document.fullscreenElement && document.fullscreenElement === ref.current);
    document.addEventListener("fullscreenchange", sync);
    return () => document.removeEventListener("fullscreenchange", sync);
  }, [ref]);
  const supported = typeof document !== "undefined" && !!document.fullscreenEnabled;
  const toggle = useCallback(() => {
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    else void ref.current?.requestFullscreen?.().catch(() => undefined);
  }, [ref]);
  return { on, supported, toggle };
}

/** Keys typed into a field, or pressed with a modifier or inside a modal dialog, are not shortcuts. */
export function isShortcut(e: KeyboardEvent): boolean {
  if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return false;
  const el = e.target as HTMLElement | null;
  if (!el || typeof el.closest !== "function") return true;
  return !el.closest("input, textarea, select, [contenteditable=''], [contenteditable='true'], [role=dialog], [role=slider], [role=grid], video");
}
