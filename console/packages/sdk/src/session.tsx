import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { apiFetch, clearToken, getToken, setToken } from "./api";
import { z } from "zod";

const EXPIRED_EVENT = "kal:session-expired";

type Session = {
  token: string | null;
  signIn: (token: string) => void;
  signOut: () => void;
};

const SessionContext = createContext<Session | null>(null);

/** Called by the query client when any request is refused with 401. */
export function announceSessionExpired(): void {
  window.dispatchEvent(new Event(EXPIRED_EVENT));
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const [token, setTokenState] = useState<string | null>(() => getToken());

  const signIn = useCallback((t: string) => {
    setToken(t);
    setTokenState(t);
  }, []);

  const forget = useCallback(() => {
    clearToken();
    setTokenState(null);
    void clearBrowserData();
  }, []);

  const signOut = useCallback(() => {
    // Ends the session at IAM, so a copy of the token stops working too; signing out never waits for it.
    if (getToken()) void apiFetch("/api/iam/v1/auth/logout", z.unknown(), { method: "POST", keepalive: true }).catch(() => {});
    forget();
  }, [forget]);

  useEffect(() => {
    const onExpired = () => forget();
    window.addEventListener(EXPIRED_EVENT, onExpired);
    return () => window.removeEventListener(EXPIRED_EVENT, onExpired);
  }, [forget]);

  const value = useMemo(() => ({ token, signIn, signOut }), [token, signIn, signOut]);
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): Session {
  const ctx = useContext(SessionContext);
  if (!ctx) throw new Error("useSession must be used inside SessionProvider");
  return ctx;
}

/**
 * Deletes what the console kept in this browser for the person signing out: the charts' IndexedDB caches
 * ("kal-…" databases) and the query snapshots ("kal.snap." keys), so the next person starts clean.
 */
export async function clearBrowserData(): Promise<void> {
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      if (k?.startsWith(SNAPSHOT_PREFIX)) localStorage.removeItem(k);
    }
  } catch {
    /* storage unavailable */
  }
  if (typeof indexedDB === "undefined" || typeof indexedDB.databases !== "function") return;
  const dbs = await indexedDB.databases().catch(() => []);
  await Promise.all(
    dbs
      .map((d) => d.name)
      .filter((n): n is string => !!n && n.startsWith("kal-"))
      .map(
        (n) =>
          new Promise<void>((resolve) => {
            const r = indexedDB.deleteDatabase(n);
            r.onsuccess = r.onerror = r.onblocked = () => resolve();
          }),
      ),
  );
}

export const SNAPSHOT_PREFIX = "kal.snap.";
