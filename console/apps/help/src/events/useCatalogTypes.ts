/**
 * The reference joined with the catalogue's live types: every configured type in the catalogue's order and colour,
 * with its reference text when there is one; reference types the catalogue does not have come last, marked unused.
 * When the events service cannot be asked, the reference alone, in the catalogue's starting colours.
 */
import { useMemo } from "react";
import { useLocale } from "@openkaldera/app-sdk";
import { DEFAULT_COLORS, EVENT_REFERENCE } from "../content/eventTypes";
import { pick, type EventReference } from "../content/types";
import { useEventTypes } from "../shared/useEventTypes";

export type CatalogType = { code: string; name: string; color: string; inUse: boolean; configured: boolean; ref: EventReference | null };

export function useCatalogTypes() {
  const locale = useLocale();
  const live = useEventTypes();
  const types = useMemo<CatalogType[]>(() => {
    const refs = new Map(EVENT_REFERENCE.map((r) => [r.code, r]));
    const out: CatalogType[] = [];
    for (const t of live.data ?? []) {
      const ref = refs.get(t.code) ?? null;
      out.push({ code: t.code, name: locale === "id" && t.name_id ? t.name_id : t.name_en, color: t.color, inUse: t.active, configured: true, ref });
      refs.delete(t.code);
    }
    for (const r of refs.values()) {
      out.push({ code: r.code, name: pick(r.name, locale), color: DEFAULT_COLORS[r.code] ?? "#868e96", inUse: !live.data, configured: !live.data, ref: r });
    }
    return out;
  }, [live.data, locale]);
  return { types, live };
}
