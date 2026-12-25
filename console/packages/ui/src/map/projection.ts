/** Web Mercator projection from WGS 84 to a screen box, for display only; stored geography stays WGS 84. */

export type LonLat = { lon: number; lat: number };
export type Box = { x: number; y: number; width: number; height: number };

const MAX_LAT = 85.05112878;

function mercator(p: LonLat): { x: number; y: number } {
  const lat = Math.max(-MAX_LAT, Math.min(MAX_LAT, p.lat));
  const x = (p.lon * Math.PI) / 180;
  const y = Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360));
  return { x, y };
}

/** Fits the points into the viewport with padding, keeping the aspect ratio. */
export function fitProjection(points: LonLat[], viewport: { width: number; height: number; padding?: number }) {
  const pad = viewport.padding ?? 48;
  const merc = points.map(mercator);
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of merc) {
    minX = Math.min(minX, p.x);
    maxX = Math.max(maxX, p.x);
    minY = Math.min(minY, p.y);
    maxY = Math.max(maxY, p.y);
  }
  // A single point, or points on a line, still need a non-zero extent.
  if (!Number.isFinite(minX)) {
    minX = -0.001;
    maxX = 0.001;
    minY = -0.001;
    maxY = 0.001;
  }
  if (maxX - minX < 1e-9) {
    minX -= 0.001;
    maxX += 0.001;
  }
  if (maxY - minY < 1e-9) {
    minY -= 0.001;
    maxY += 0.001;
  }
  const innerW = viewport.width - pad * 2;
  const innerH = viewport.height - pad * 2;
  const scale = Math.min(innerW / (maxX - minX), innerH / (maxY - minY));
  const offsetX = pad + (innerW - (maxX - minX) * scale) / 2;
  const offsetY = pad + (innerH - (maxY - minY) * scale) / 2;

  return {
    scale,
    project(p: LonLat): { x: number; y: number } {
      const m = mercator(p);
      return {
        x: offsetX + (m.x - minX) * scale,
        // Screen y grows downwards, so north is at the top.
        y: offsetY + (maxY - m.y) * scale,
      };
    },
    /** The WGS 84 point at a screen position (the inverse of `project`). */
    invert(p: { x: number; y: number }): LonLat {
      const mx = (p.x - offsetX) / scale + minX;
      const my = maxY - (p.y - offsetY) / scale;
      return { lon: (mx * 180) / Math.PI, lat: ((2 * Math.atan(Math.exp(my)) - Math.PI / 2) * 180) / Math.PI };
    },
  };
}

/** Metres per screen pixel at the view's scale, for the scale bar. Approximate, at the view's mean latitude. */
export function metresPerPixel(scale: number, latitude: number): number {
  // Mercator scale factor at the latitude: 1 / cos(lat). Earth circumference 40075016.686 m over 2π in radians.
  const metresPerRadian = 40075016.686 / (2 * Math.PI);
  const cosLat = Math.cos((latitude * Math.PI) / 180);
  return metresPerRadian * cosLat / scale;
}
