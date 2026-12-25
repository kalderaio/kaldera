/**
 * One event-catalogue SSE connection per tab and catalogue, shared by every subscriber: over HTTP/1.1 a browser
 * opens at most six connections per host, and each long-lived stream holds one.
 *
 * It opens with the first subscriber, closes with the last and while the page is hidden (pagelife.ts), and
 * reconnects with backoff. After any reconnection subscribers get a "reconnect" message and should refetch, since
 * changes made meanwhile were not delivered.
 */
import { useEffect, useRef } from "react";
import { getToken } from "./api";
import { onPageHide, pageHidden, pageShown } from "./pagelife";
import { readSse } from "./sse";

export const CATALOGUE_STREAM_URL = "/api/events/v1/events/stream";

/** A message from the stream: its SSE event name (create, update, delete, restore, measure, alert) and parsed data. */
export type CatalogueMessage = { event: string; data: unknown } | { event: "reconnect"; data: null };
export type CatalogueListener = (m: CatalogueMessage) => void;

type Hub = { listeners: Set<CatalogueListener>; stop: (() => void) | null };

const hubs = new Map<string, Hub>();

export function catalogueStreamUrl(catalogue = "main"): string {
  return catalogue === "main" ? CATALOGUE_STREAM_URL : `${CATALOGUE_STREAM_URL}?catalogue=${encodeURIComponent(catalogue)}`;
}

function emit(hub: Hub, m: CatalogueMessage) {
  for (const l of [...hub.listeners]) {
    try {
      l(m);
    } catch {
      // A listener's failure must not stop the others.
    }
  }
}

function start(hub: Hub, url: string, fetchImpl: typeof fetch): () => void {
  const ctrl = new AbortController();
  let attempt = 0;
  let connectedOnce = false;
  const run = async () => {
    while (!ctrl.signal.aborted) {
      if (pageHidden()) {
        await pageShown(ctrl.signal);
        continue;
      }
      const conn = new AbortController();
      const stop = () => conn.abort();
      ctrl.signal.addEventListener("abort", stop, { once: true });
      const offHide = onPageHide(stop);
      try {
        const token = getToken();
        const res = await fetchImpl(url, {
          headers: { Accept: "text/event-stream", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
          signal: conn.signal,
          cache: "no-store",
        });
        if (res.status === 401 || res.status === 403) {
          // Not allowed (or signed out): wait long before asking again; the session may change.
          attempt = Math.max(attempt, 5);
        } else if (res.ok && res.body) {
          if (connectedOnce) emit(hub, { event: "reconnect", data: null });
          connectedOnce = true;
          attempt = 0;
          await readSse(
            res.body,
            {
              onEvent: (ev) => {
                let data: unknown = null;
                try {
                  data = JSON.parse(ev.data);
                } catch {
                  return;
                }
                emit(hub, { event: ev.event, data });
              },
            },
            conn.signal,
          );
        }
      } catch {
        // Reconnect below.
      } finally {
        ctrl.signal.removeEventListener("abort", stop);
        offHide();
      }
      if (ctrl.signal.aborted) return;
      if (pageHidden()) continue;
      const delay = Math.min(30, 2 ** attempt++) * 1000;
      await new Promise((r) => setTimeout(r, delay));
    }
  };
  void run();
  return () => ctrl.abort();
}

/** Listens to the tab's stream of one catalogue (main by default); returns the unsubscribe function. */
export function subscribeCatalogue(listener: CatalogueListener, fetchImpl: typeof fetch = (...a) => fetch(...a), catalogue = "main"): () => void {
  let hub = hubs.get(catalogue);
  if (!hub) {
    hub = { listeners: new Set(), stop: null };
    hubs.set(catalogue, hub);
  }
  const h = hub;
  h.listeners.add(listener);
  if (!h.stop) h.stop = start(h, catalogueStreamUrl(catalogue), fetchImpl);
  return () => {
    h.listeners.delete(listener);
    if (h.listeners.size === 0 && h.stop) {
      h.stop();
      h.stop = null;
      hubs.delete(catalogue);
    }
  };
}

/** For tests. */
export function _catalogueListeners(): number {
  return [...hubs.values()].reduce((n, h) => n + h.listeners.size, 0);
}

/** React: listen to the tab's stream of a catalogue while mounted (and while `enabled`). */
export function useCatalogueStream(listener: CatalogueListener, enabled = true, catalogue = "main"): void {
  const ref = useRef(listener);
  ref.current = listener;
  useEffect(() => {
    if (!enabled) return;
    return subscribeCatalogue((m) => ref.current(m), undefined, catalogue);
  }, [enabled, catalogue]);
}
