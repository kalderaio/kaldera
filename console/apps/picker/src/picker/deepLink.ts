/**
 * The picker's deep link: ?event=<id>, or a window ?start=&end= (RFC 3339) with ?channels=<sid,…> and ?spec=1, and
 * ?type=<code> from the assistant's "Use in picker", which only preselects the type in the form; the analyst saves.
 */
import type { PickWindow } from "@openkaldera/wavecharts";
import type { EventType } from "../api";

export const MAX_LINK_WINDOW_MS = 6 * 3600_000;
const MAX_LINK_CHANNELS = 24;

export type PickerLink = {
  event: string | null;
  window: PickWindow | null;
  channels: string[] | null;
  spec: boolean | null;
  type: string | null;
};

function time(s: string | null): number | null {
  if (!s || !/^\d{4}-\d{2}-\d{2}T/.test(s)) return null;
  const t = Date.parse(s);
  return Number.isFinite(t) ? t : null;
}

export function parsePickerLink(params: URLSearchParams): PickerLink {
  const start = time(params.get("start"));
  const end = time(params.get("end"));
  const window = start !== null && end !== null && end > start && end - start <= MAX_LINK_WINDOW_MS ? { start, end } : null;
  const raw = params.get("channels");
  const channels = raw ? [...new Set(raw.split(",").map((s) => s.trim()).filter((s) => s.startsWith("FDSN:")))].slice(0, MAX_LINK_CHANNELS) : [];
  const spec = params.get("spec");
  return {
    event: params.get("event") || null,
    window,
    channels: channels.length ? channels : null,
    spec: spec === "1" || spec === "true" ? true : spec === "0" || spec === "false" ? false : null,
    type: params.get("type")?.trim() || null,
  };
}

/** The seismogram window for a linked signal: the signal with room around it, as opening an event gives. */
export function paddedWindow(w: PickWindow): PickWindow {
  const pad = Math.max(30_000, (w.end - w.start) * 0.6);
  return { start: w.start - pad, end: w.end + pad };
}

/**
 * Whether the linked type may be preselected in this draft: an active code of the site's list, the linked event's
 * draft (or a new draft for a window), a type the form does not hold yet, and a draft the analyst may change.
 */
export function linkedTypeFor(
  link: Pick<PickerLink, "type" | "event">,
  draft: { id: string | null; type: string } | null,
  types: EventType[] | undefined,
  readOnly: boolean,
): string | null {
  if (!link.type || !draft || readOnly || !types) return null;
  if (!types.some((t) => t.code === link.type && t.active)) return null;
  if (link.event ? draft.id !== link.event : draft.id !== null) return null;
  return draft.type === link.type ? null : link.type;
}
