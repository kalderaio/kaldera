import { useCallback, useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { apiFetch, useMe, type Me } from "@openkaldera/sdk";

// Favourites follow the person: they are kept in their account and come with /v1/me. Recent apps and the selected
// project are per-browser conveniences; every read and write of browser storage tolerates it being unavailable.

const FAVORITES_KEY = "kal.favorites";
const RECENTS_KEY = "kal.recents";
export const MAX_RECENTS = 6;

function readList(key: string): string[] {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function writeList(key: string, list: string[]): void {
  try {
    localStorage.setItem(key, JSON.stringify(list));
  } catch {
    // Optional.
  }
}

/** Moves id to the front, removes duplicates, keeps at most max entries. */
export function pushRecent(list: string[], id: string, max = MAX_RECENTS): string[] {
  return [id, ...list.filter((x) => x !== id)].slice(0, max);
}

export function toggleFavorite(list: string[], id: string): string[] {
  return list.includes(id) ? list.filter((x) => x !== id) : [...list, id];
}

const favoritesResponse = z.object({ apps: z.array(z.string()) });
const ME_KEY = ["iam", "me"] as const;

/**
 * The person's favourite apps, saved to their account. Changes show at once and are sent in order; a change the
 * account refuses is undone. Favourites this browser kept before they moved to the account are carried over once.
 * Without an account to keep them (another kind of principal, or IAM unreachable) they stay in this browser.
 */
export function useFavorites(): [string[], (id: string) => void] {
  const me = useMe();
  const qc = useQueryClient();
  const server = me.data?.favorite_apps ?? undefined;
  const [local, setLocal] = useState(() => readList(FAVORITES_KEY));
  const queue = useRef(Promise.resolve());

  const save = useCallback(
    (next: string[], previous: string[]) => {
      qc.setQueryData<Me>(ME_KEY, (m) => (m ? { ...m, favorite_apps: next } : m));
      queue.current = queue.current.then(() =>
        apiFetch("/api/iam/v1/me/favorites", favoritesResponse, { method: "PUT", body: JSON.stringify({ apps: next }) }).then(
          (r) => void qc.setQueryData<Me>(ME_KEY, (m) => (m ? { ...m, favorite_apps: r.apps } : m)),
          () => void qc.setQueryData<Me>(ME_KEY, (m) => (m ? { ...m, favorite_apps: previous } : m)),
        ),
      );
    },
    [qc],
  );

  useEffect(() => {
    if (!server || local.length === 0) return;
    if (server.length === 0) save(local, server);
    writeList(FAVORITES_KEY, []);
    setLocal([]);
  }, [server, local, save]);

  const list = server ?? local;
  const toggle = useCallback(
    (id: string) => {
      const next = toggleFavorite(list, id);
      if (server) {
        save(next, list);
      } else {
        writeList(FAVORITES_KEY, next);
        setLocal(next);
      }
    },
    [list, server, save],
  );
  return [list, toggle];
}

export function useRecents(currentAppId: string | null): string[] {
  const [list, setList] = useState(() => readList(RECENTS_KEY));
  useEffect(() => {
    if (!currentAppId) return;
    setList((l) => {
      if (l[0] === currentAppId) return l;
      const next = pushRecent(l, currentAppId);
      writeList(RECENTS_KEY, next);
      return next;
    });
  }, [currentAppId]);
  return list;
}

/** A stored choice among options, falling back to the first option when the stored one no longer exists. */
export function useStoredChoice<T extends { id: string }>(key: string, options: T[]): [T, (id: string) => void] {
  const [id, setId] = useState<string>(() => {
    try {
      return localStorage.getItem(key) ?? "";
    } catch {
      return "";
    }
  });
  const choice = options.find((o) => o.id === id) ?? options[0]!;
  const set = useCallback(
    (next: string) => {
      setId(next);
      try {
        localStorage.setItem(key, next);
      } catch {
        // Optional.
      }
    },
    [key],
  );
  return [choice, set];
}
