/** Help content is written in both languages side by side, so a translation can never fall behind silently. */
export type Localized = { en: string; id: string };

export function pick(l: Localized, locale: string): string {
  return locale === "id" ? l.id : l.en;
}

export type Guide = {
  id: string;
  /** Which part of the work it is about, for the tile's icon and grouping. */
  area: "picking" | "monitoring" | "data" | "operations";
  title: Localized;
  summary: Localized;
  /** Where in the console it happens. */
  where: { label: Localized; path: string };
  steps: Localized[];
  tips?: Localized[];
};

/** How an event type looks on a seismogram, for the schematic drawn in code (not real data). */
export type Signature = {
  onset: "impulsive" | "emergent";
  /** Seconds of the schematic trace. */
  seconds: number;
  /** Dominant frequency band, Hz. */
  band: [number, number];
  /** A clear S arrival after P, and how long after (s), for a schematic of a local volcano-tectonic event. */
  s?: number;
  /** Several bursts within the event (multiphase). */
  bursts?: number;
  /** Continuous (tremor): no clear start or end in the window. */
  continuous?: boolean;
  /** A slow rise to a broad maximum (rockfalls, pyroclastic density currents). */
  spindle?: boolean;
  /** An air-coupled arrival after the seismic onset (explosions). */
  airwave?: number;
};

export type EventReference = {
  code: string;
  name: Localized;
  aka?: string;
  what: Localized;
  looks: Localized;
  means: Localized;
  pick: Localized;
  signature: Signature;
};

export type Term = { term: string; aka?: string; definition: Localized; see?: string };
