import type { AssistantPageContext } from "@openkaldera/app-sdk";

/** The seismogram's filter ("bp:1:15", "hp:1", "lp:1") as the assistant's context reads it. */
export function assistantFilter(f: string | null): AssistantPageContext["filter"] {
  const [kind, a, b] = (f ?? "").split(":");
  const lo = Number(a);
  const hi = Number(b);
  if (kind === "bp" && Number.isFinite(lo) && Number.isFinite(hi)) return { kind: "bandpass", low_hz: lo, high_hz: hi };
  if (kind === "hp" && Number.isFinite(lo)) return { kind: "highpass", low_hz: lo };
  if (kind === "lp" && Number.isFinite(lo)) return { kind: "lowpass", high_hz: lo };
  return undefined;
}

/** What the picker shows: the volcano, catalogue, open event, seismogram window, its channels and filter. */
export function pickerContext(o: {
  volcano: { id: string; display_name?: string | null } | null;
  catalogue: string;
  event: string | null;
  eventLabel?: string;
  window: { start: number; end: number } | null;
  channels: string[];
  filter: string | null;
  spectrogram: boolean;
}): AssistantPageContext | null {
  if (!o.volcano) return null;
  const iso = (ms: number) => new Date(ms).toISOString();
  return {
    volcano: o.volcano.id,
    catalogue: o.catalogue,
    event: o.event,
    ...(o.window ? { selection: { start: iso(o.window.start), end: iso(o.window.end) } } : {}),
    channels: o.channels.slice(0, 24),
    ...(assistantFilter(o.filter) ? { filter: assistantFilter(o.filter) } : {}),
    view: { spectrogram: o.spectrogram },
    display: { volcano: o.volcano.display_name ?? undefined, ...(o.eventLabel ? { event: o.eventLabel } : {}) },
  };
}
