export type Layers = { hypocentres: boolean; observed: boolean; modelled: boolean; source: boolean };

export const ALL_LAYERS: Layers = { hypocentres: true, observed: true, modelled: true, source: true };

export type SceneView = "3d" | "section" | "plan";

/** Section lines through the summit, by the azimuth of their right-hand end. */
export const SECTIONS = [
  { azimuth: 90, from: "W", to: "E" },
  { azimuth: 0, from: "S", to: "N" },
  { azimuth: 45, from: "SW", to: "NE" },
  { azimuth: 135, from: "NW", to: "SE" },
] as const;
