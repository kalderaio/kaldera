import { useCallback, useEffect, useRef, useState } from "react";

/** What the console's nginx serves at /version: the release from the pod, the commit from the image. */
export type ConsoleVersion = { release?: string; commit?: string };

export const DEV_RELEASE = "0.0.0-dev";
export const isDevRelease = (release?: string) => !release || release === DEV_RELEASE;
export const UPDATE_CHECK_MS = 5 * 60_000;

/** Reads /version; null when it cannot be read. */
export async function fetchConsoleVersion(): Promise<ConsoleVersion | null> {
  try {
    const r = await fetch("/version", { headers: { Accept: "application/json" }, cache: "no-store" });
    return r.ok ? ((await r.json()) as ConsoleVersion) : null;
  } catch {
    return null;
  }
}

/**
 * The release this tab was loaded with stays the reference; a later, different release is returned until it is
 * dismissed. Checks every UPDATE_CHECK_MS and whenever the window comes back into view. Development builds never
 * report an update.
 */
export function useNewRelease(): { release: string | null; dismiss: () => void } {
  const loaded = useRef<string | null | undefined>(undefined);
  const [latest, setLatest] = useState<string | null>(null);
  const [dismissed, setDismissed] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    const check = async () => {
      const v = await fetchConsoleVersion();
      if (!live || !v) return;
      const release = v.release ?? "";
      if (loaded.current === undefined) {
        loaded.current = isDevRelease(release) ? null : release;
        return;
      }
      if (loaded.current !== null && !isDevRelease(release)) setLatest(release);
    };
    void check();
    const id = setInterval(check, UPDATE_CHECK_MS);
    const onVisible = () => {
      if (document.visibilityState === "visible") void check();
    };
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      live = false;
      clearInterval(id);
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);
  const dismiss = useCallback(() => setDismissed(latest), [latest]);
  const release = latest && latest !== loaded.current && latest !== dismissed ? latest : null;
  return { release, dismiss };
}
