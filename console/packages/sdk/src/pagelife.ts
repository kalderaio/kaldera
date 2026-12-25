/**
 * Long-lived streams and the back-forward cache: a frozen page keeps its open streams, and over HTTP/1.1 (six
 * connections per host) a few such pages starve the next page load, which then hangs. So streams close when the
 * page is hidden and reconnect when it is shown.
 */

let hidden = false;
const waiters = new Set<() => void>();
const hideListeners = new Set<() => void>();

if (typeof window !== "undefined") {
  window.addEventListener("pagehide", () => {
    hidden = true;
    for (const f of [...hideListeners]) f();
  });
  window.addEventListener("pageshow", () => {
    hidden = false;
    for (const f of [...waiters]) f();
    waiters.clear();
  });
}

/** Whether the page is hidden (in the back-forward cache, or being unloaded). */
export function pageHidden(): boolean {
  return hidden;
}

/** Calls f when the page is hidden; returns the unsubscribe function. */
export function onPageHide(f: () => void): () => void {
  hideListeners.add(f);
  return () => hideListeners.delete(f);
}

/** Resolves at once while the page is shown, otherwise when it is shown again (or when signal aborts). */
export function pageShown(signal?: AbortSignal): Promise<void> {
  if (!hidden) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      waiters.delete(done);
      resolve();
    };
    waiters.add(done);
    signal?.addEventListener("abort", done, { once: true });
  });
}

/** For tests: pretend the page was hidden or shown. */
export function _simulatePage(state: "hide" | "show"): void {
  window.dispatchEvent(new Event(state === "hide" ? "pagehide" : "pageshow"));
}
