/** The bundled content, loaded when the app first opens (its own chunk) and prepared once per language. */
import { useQuery } from "@tanstack/react-query";
import { PERMISSION_INFO, useCurrentApp, useLocale } from "@openkaldera/app-sdk";
import { toService, type Service } from "../api/openapi";
import { permissionRows, type PermissionRow } from "../authz/model";
import { buildIndex, type Entry } from "../search/search";
import { toLibrary, type Library } from "./library";
import type { Content } from "./types";

export type Developer = Library & {
  services: Service[];
  permissions: PermissionRow[];
  index: Entry[];
  model: string;
  links: Record<string, string>;
};

export function prepare(c: Content, lang = "en"): Developer {
  const lib = toLibrary(c, lang);
  const known = new Set(Object.keys(PERMISSION_INFO));
  const services = c.specs.map((s) => toService(s, known)).sort((a, b) => a.title.localeCompare(b.title));
  const permissions = permissionRows(c.routes);
  return { ...lib, services, permissions, index: buildIndex(lib, services, permissions), model: c.model, links: c.links };
}


export function useDeveloper() {
  const lang = useLocale();
  return useQuery({ queryKey: ["developer-content", lang], queryFn: async () => prepare((await import("virtual:developer-content")).default, lang), staleTime: Infinity, gcTime: Infinity });
}

/** The app's base path ("/developer"), for links built from content. */
export function useBase(): string {
  return useCurrentApp()?.basePath ?? "/developer";
}
