/** The bundled content, loaded when the app first opens (its own chunk) and prepared once. */
import { useQuery } from "@tanstack/react-query";
import { PERMISSION_INFO, useCurrentApp } from "@kalderaio/app-sdk";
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

export function prepare(c: Content): Developer {
  const lib = toLibrary(c);
  const known = new Set(Object.keys(PERMISSION_INFO));
  const services = c.specs.map((s) => toService(s, known)).sort((a, b) => a.title.localeCompare(b.title));
  const permissions = permissionRows(c.routes);
  return { ...lib, services, permissions, index: buildIndex(lib, services, permissions), model: c.model, links: c.links };
}

let cached: Promise<Developer> | null = null;
const load = () =>
  (cached ??= import("virtual:developer-content")
    .then((m) => prepare(m.default))
    .catch((e: unknown) => {
      cached = null;
      throw e;
    }));

export function useDeveloper() {
  return useQuery({ queryKey: ["developer-content"], queryFn: load, staleTime: Infinity, gcTime: Infinity });
}

/** The app's base path ("/developer"), for links built from content. */
export function useBase(): string {
  return useCurrentApp()?.basePath ?? "/developer";
}
