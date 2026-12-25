/**
 * The volcano the console is on: read from the open page's address, kept for the next page, and changed from the top
 * bar. Pages that are about one volcano declare it in their route (AppRoute.volcano).
 */
import { useEffect, useRef } from "react";
import { useLocation, useNavigate } from "react-router";
import type { VolcanoScope } from "@openkaldera/app-sdk";
import { useVolcanoList, VOLCANO_PARAM, type VolcanoRef } from "@openkaldera/registry/volcanoes";
import type { RegisteredApp } from "../registry";
import { routeFor } from "./navigation";

const KEY = "kal.volcano";

/** This tab's volcano, else the last one used in this browser: two tabs can stay on two volcanoes. */
function remembered(): string | null {
  try {
    return sessionStorage.getItem(KEY) ?? localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

function remember(id: string | null): void {
  try {
    for (const s of [sessionStorage, localStorage]) {
      if (id) s.setItem(KEY, id);
      else s.removeItem(KEY);
    }
  } catch {
    // Remembering is a convenience.
  }
}

/** What stays in the address on another volcano: the time window and the screen mode. A station or an event is the old one's. */
const KEPT = ["range", "from", "to", "start", "end", "days", "hours", "bin", "catalogue", "wall"];

/** Where the open page is for volcano `id`. From one record's page that is the nearest of the app's pages above it. */
export function addressFor(id: string, pathname: string, search: string, base: string, routePath: string, scope: VolcanoScope, pages: string[]): string {
  const parts = routePath.split("/");
  const at = parts.findIndex((p) => p.startsWith(":"));
  const here = pathname.slice(base.length).replace(/^\/+|\/+$/g, "").split("/");
  const old = new URLSearchParams(search);
  const next = new URLSearchParams();
  for (const k of KEPT) if (old.get(k)) next.set(k, old.get(k)!);
  if (scope === "path") here[at] = encodeURIComponent(id);
  else {
    next.set(VOLCANO_PARAM, id);
    if (at >= 0) here.splice(at);
    while (at >= 0 && here.length > 0 && !pages.includes(here.join("/"))) here.pop();
  }
  const path = here.filter(Boolean).join("/");
  return `${base}${path ? `/${path}` : ""}${next.size ? `?${next}` : ""}`;
}

export type VolcanoContext = {
  /** Undefined until the registry answers. */
  volcanoes: VolcanoRef[] | undefined;
  /** The open page's volcano; null on a page that is not about one. */
  volcano: VolcanoRef | null;
  choose: (id: string) => void;
  /** The page waits a moment for its volcano, so that it does not first load another one's data. */
  hold: boolean;
};

export function useVolcanoContext(app: RegisteredApp | undefined, enabled: boolean): VolcanoContext {
  const { pathname, search, hash, state } = useLocation();
  const navigate = useNavigate();
  const { volcanoes } = useVolcanoList(enabled);
  const route = routeFor(pathname, app);
  const scope: VolcanoScope = !route || app?.kind !== "builtin" ? false : (route.volcano ?? app.def.volcano ?? false);
  const several = volcanoes ? volcanoes.length > 1 : null;

  const params = new URLSearchParams(search);
  let shown: string | null = null;
  if (scope === true) shown = params.get(VOLCANO_PARAM);
  else if (scope === "path" && route && app) {
    const at = route.path.split("/").findIndex((p) => p.startsWith(":"));
    const part = pathname.slice(app.summary.basePath.length).replace(/^\/+/, "").split("/")[at];
    shown = part ? decodeURIComponent(part) : null;
  }

  // A page that needs a volcano and has none in its address gets the remembered one, else the first.
  // One that turns out to be gone gives way to the first; one a link asked for stays, and the page says it has none.
  const added = useRef<string | null>(null);
  let missing: string | null = null;
  const gone = !!shown && shown === added.current && !!volcanoes && !volcanoes.some((v) => v.id === shown);
  if (scope === true && (!shown || gone) && several !== false) {
    const last = remembered();
    missing = !volcanoes ? last : (volcanoes.find((v) => v.id === last) ?? volcanoes[0])!.id;
  }
  const settled = useRef<string | null>(null);
  const hold = missing !== null && settled.current !== pathname;
  useEffect(() => {
    if (missing === null) {
      settled.current = pathname;
      return;
    }
    added.current = missing;
    params.set(VOLCANO_PARAM, missing);
    void navigate({ pathname, search: `?${params}`, hash }, { replace: true, state });
    // `params` is `search`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [missing, pathname, search, hash, navigate]);

  useEffect(() => {
    if (several === false) remember(null);
    else if (shown && volcanoes?.some((v) => v.id === shown)) remember(shown);
  }, [several, shown, volcanoes]);

  const find = (id: string) => volcanoes?.find((v) => v.id === id) ?? { id, name: id };
  return {
    volcanoes,
    volcano: several === false ? (volcanoes?.[0] ?? null) : shown ? find(shown) : null,
    hold,
    choose: (id) => {
      if (!scope || !route || !app) return;
      remember(id);
      void navigate(addressFor(id, pathname, search, app.summary.basePath, route.path, scope, app.kind === "builtin" ? app.def.routes.map((r) => r.path) : []));
    },
  };
}
