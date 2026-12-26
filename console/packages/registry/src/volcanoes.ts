/**
 * The volcano a page is about. The address holds it (?volcano=), so a link opens the same volcano for whoever gets
 * it; the console's top bar changes it, and adds it to the address when a page opens without one.
 */
import { createElement, Fragment, useEffect, type ReactNode } from "react";
import { z } from "zod";
import { useQuery } from "@tanstack/react-query";
import { useSearchParams } from "react-router";
import { apiFetch } from "@openkaldera/sdk";
import { networkDocSchema, type NetworkDocument } from "./schema";

export const VOLCANO_PARAM = "volcano";

/** A volcano's public alert level, lowest first. The Indonesian names are the official terms in both languages. */
export const ALERT_LEVELS = {
  normal: { rank: 1, numeral: "I", name: "Normal", color: "#2f9e44" },
  waspada: { rank: 2, numeral: "II", name: "Waspada", color: "#f2c200" },
  siaga: { rank: 3, numeral: "III", name: "Siaga", color: "#f76707" },
  awas: { rank: 4, numeral: "IV", name: "Awas", color: "#e03131" },
} as const;
export type AlertLevel = keyof typeof ALERT_LEVELS;

export type VolcanoRef = { id: string; name: string };

/** Every volcano of the installation the person may see, by name. Shares the network document other pages load. */
export function useVolcanoList(enabled = true): { volcanoes: VolcanoRef[] | undefined; pending: boolean } {
  const q = useQuery({
    queryKey: ["network"],
    queryFn: () => apiFetch("/api/registry/v1/network", networkDocSchema),
    staleTime: 60_000,
    enabled,
    select: volcanoRefs,
  });
  return { volcanoes: q.data, pending: q.isPending };
}

const zonesSchema = z.object({ volcanoes: z.array(z.object({ id: z.string(), timezone: z.string().nullish() })).nullish() });

/** Each volcano's time zone, by its id. */
export function useVolcanoZones(enabled = true): ReadonlyMap<string, string> | undefined {
  const q = useQuery({
    queryKey: ["volcano-zones"],
    queryFn: () => apiFetch("/api/events/v1/volcanoes", zonesSchema),
    staleTime: 600_000,
    retry: false,
    enabled,
    select: zonesById,
  });
  return q.data;
}

const zonesById = (d: z.infer<typeof zonesSchema>) => new Map((d.volcanoes ?? []).flatMap((v) => (v.timezone ? [[v.id, v.timezone] as const] : [])));

const volcanoRefs = (d: NetworkDocument): VolcanoRef[] =>
  d.volcanoes.map((v) => ({ id: v.id, name: v.display_name || v.id })).sort((a, b) => a.name.localeCompare(b.name));

/**
 * The page's volcano among those its service has: the one in the address, else `preferred`, else the first. One the
 * service does not have is `missing`, never quietly another: the page then shows VolcanoMissing.
 */
export function chooseVolcano<T extends { id: string }>(list: T[] | undefined, asked: string | null, preferred?: (v: T) => boolean): { volcano: T | null; missing: string | null } {
  const all = list ?? [];
  const found = asked ? all.find((v) => v.id === asked) : ((preferred && all.find(preferred)) ?? all[0]);
  return { volcano: found ?? null, missing: asked && !found && all.length > 0 ? asked : null };
}

export function useChosenVolcano<T extends { id: string }>(list: T[] | undefined, preferred?: (v: T) => boolean) {
  const [params] = useSearchParams();
  return chooseVolcano(list, params.get(VOLCANO_PARAM), preferred);
}

/** For a page of one record (a report, a campaign): the address, and so the top bar, follow the record's volcano. */
export function useRecordVolcano(id: string | null | undefined): void {
  const [params, setParams] = useSearchParams();
  const shown = params.get(VOLCANO_PARAM);
  useEffect(() => {
    if (!id || shown === id) return;
    setParams(
      (p) => {
        const next = new URLSearchParams(p);
        next.set(VOLCANO_PARAM, id);
        return next;
      },
      { replace: true },
    );
  }, [id, shown, setParams]);
}

/** Starts the page again on another volcano, for pages whose own state (a draft, chosen stations) belongs to one. */
export function PerVolcano({ children }: { children: ReactNode }) {
  return createElement(Fragment, { key: useSearchParams()[0].get(VOLCANO_PARAM) ?? "" }, children);
}
