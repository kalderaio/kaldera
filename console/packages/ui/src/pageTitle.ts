import { useEffect, useSyncExternalStore } from "react";

/**
 * The name a detail page gives itself for the breadcrumbs, which the shell otherwise builds from the URL (an id).
 * Keyed by path, so a title never outlives its page. PageHeader registers its title.
 */
const titles = new Map<string, string>();
const listeners = new Set<() => void>();
let version = 0;
const emit = () => {
  version++;
  for (const l of listeners) l();
};

/** Names the current page in the breadcrumbs. Pass undefined while the name is not known yet. */
export function usePageTitle(title: string | undefined) {
  useEffect(() => {
    if (!title) return;
    const path = window.location.pathname;
    titles.set(path, title);
    emit();
    return () => {
      if (titles.get(path) === title) {
        titles.delete(path);
        emit();
      }
    };
  }, [title]);
}

/** For the shell: the title a page gave the path, if any. */
export function usePageTitleFor(pathname: string): string | undefined {
  useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => version,
  );
  return titles.get(pathname);
}
