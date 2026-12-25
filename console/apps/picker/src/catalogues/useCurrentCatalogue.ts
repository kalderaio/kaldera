import { useCallback, useContext, useEffect, useMemo } from "react";
import { useSearchParams } from "react-router";
import { ShellContext } from "@openkaldera/app-sdk";
import { useMe } from "@openkaldera/sdk";
import { MAIN, MAIN_FALLBACK, useCatalogueRights, useCatalogues, type Catalogue, type CatalogueRights } from "../api/catalogues";
import { PARAM, readStored, resolveCatalogue, switchedSearch, writeStored } from "./current";

export type Who = { subject: string };

/** The picker app's base path, also outside the console frame. */
export function useAppBase(): string {
  return useContext(ShellContext)?.app?.basePath ?? "/picker";
}

export function useWho(): Who {
  const me = useMe();
  return useMemo(() => ({ subject: me.data?.subject ?? "" }), [me.data]);
}

/** The catalogues the caller can read, with main always first (also while the list is unavailable). */
export function useCatalogueList() {
  const q = useCatalogues();
  const list = useMemo(() => {
    const all = q.data ?? [];
    const main = all.find((c) => c.id === MAIN) ?? MAIN_FALLBACK;
    return [main, ...all.filter((c) => c.id !== MAIN && !c.archived_at).sort((a, b) => a.display_name.localeCompare(b.display_name))];
  }, [q.data]);
  return { query: q, list };
}

export type CurrentCatalogue = {
  id: string;
  catalogue: Catalogue;
  rights: CatalogueRights;
  list: Catalogue[];
  who: Who;
  setCatalogue: (id: string) => void;
};

export function useCurrentCatalogue(): CurrentCatalogue {
  const [params, setParams] = useSearchParams();
  const who = useWho();
  const { query, list } = useCatalogueList();
  const param = params.get(PARAM);
  const id = resolveCatalogue(param, readStored(who.subject), query.isSuccess ? list.map((c) => c.id) : null);
  const catalogue = list.find((c) => c.id === id) ?? { ...MAIN_FALLBACK, id, name: id, kind: "research" as const };

  useEffect(() => {
    if (param && param === id && who.subject) writeStored(who.subject, id);
  }, [param, id, who.subject]);

  const setCatalogue = useCallback(
    (next: string) => {
      writeStored(who.subject, next);
      setParams((p) => switchedSearch(p, next), { replace: true });
    },
    [who.subject, setParams],
  );

  const rights = useCatalogueRights(catalogue);
  return { id, catalogue, rights, list, who, setCatalogue };
}
