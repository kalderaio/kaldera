export const LAYOUTS = ["1", "2x2", "3x3", "4x4", "1+5"] as const;
export type LayoutId = (typeof LAYOUTS)[number];

export type Place = { col: number; row: number; colSpan: number; rowSpan: number };

/** Grid size and where each tile sits, 1-based like CSS grid lines. */
export function gridOf(layout: LayoutId): { cols: number; rows: number; places: Place[] } {
  if (layout === "1+5")
    return {
      cols: 3,
      rows: 3,
      places: [
        { col: 1, row: 1, colSpan: 2, rowSpan: 2 },
        { col: 3, row: 1, colSpan: 1, rowSpan: 1 },
        { col: 3, row: 2, colSpan: 1, rowSpan: 1 },
        { col: 1, row: 3, colSpan: 1, rowSpan: 1 },
        { col: 2, row: 3, colSpan: 1, rowSpan: 1 },
        { col: 3, row: 3, colSpan: 1, rowSpan: 1 },
      ],
    };
  const n = layout === "1" ? 1 : Number(layout[0]);
  const places: Place[] = [];
  for (let r = 1; r <= n; r++) for (let c = 1; c <= n; c++) places.push({ col: c, row: r, colSpan: 1, rowSpan: 1 });
  return { cols: n, rows: n, places };
}

export const tileCount = (layout: LayoutId) => gridOf(layout).places.length;

export type WallState = { layout: LayoutId; tiles: (string | null)[]; focus: number | null };

/** The smallest layout that shows `n` cameras. */
export function fittingLayout(n: number): LayoutId {
  return n <= 1 ? "1" : n <= 4 ? "2x2" : n <= 6 ? "1+5" : n <= 9 ? "3x3" : "4x4";
}

const isLayout = (v: string | null): v is LayoutId => !!v && (LAYOUTS as readonly string[]).includes(v);

/** Free slots are filled with cameras not yet on the wall, in order; extra tiles are dropped. */
export function fitTiles(tiles: (string | null)[], count: number, cams: string[]): (string | null)[] {
  const known = new Set(cams);
  const out = tiles.slice(0, count).map((k) => (k && known.has(k) ? k : null));
  while (out.length < count) out.push(null);
  const used = new Set(out.filter(Boolean));
  const spare = cams.filter((k) => !used.has(k));
  return out.map((k) => k ?? spare.shift() ?? null);
}

/**
 * The address wins; without a layout there, the remembered one (a query string kept in local storage); else the
 * smallest layout that fits every camera, in order. A camera taken away from the wall is left empty, not refilled, while the address
 * names the tiles.
 */
export function parseWall(params: URLSearchParams, stored: string | null, cams: string[]): WallState {
  let src = params;
  if (!isLayout(params.get("layout")) && stored) src = new URLSearchParams(stored);
  const layout = isLayout(src.get("layout")) ? (src.get("layout") as LayoutId) : fittingLayout(cams.length);
  const raw = src.get("tiles");
  const count = tileCount(layout);
  const known = new Set(cams);
  const tiles =
    raw === null
      ? fitTiles([], count, cams)
      : Array.from({ length: count }, (_, i) => {
          const k = raw.split(",")[i] ?? "";
          return k && known.has(k) ? k : null;
        });
  const f = Number(params.get("focus"));
  const focus = params.get("focus") !== null && Number.isInteger(f) && f >= 0 && f < count ? f : null;
  return { layout, tiles, focus };
}

export function wallQuery(s: Pick<WallState, "layout" | "tiles">): string {
  const tiles = [...s.tiles];
  while (tiles.length && !tiles[tiles.length - 1]) tiles.pop();
  return new URLSearchParams({ layout: s.layout, tiles: tiles.map((k) => k ?? "").join(",") }).toString();
}

/** Sets layout, tiles and focus on `prev`, keeping other parameters (wall=1 among them). */
export function wallParams(prev: URLSearchParams, s: WallState): URLSearchParams {
  const p = new URLSearchParams(prev);
  for (const [k, v] of new URLSearchParams(wallQuery(s))) p.set(k, v);
  if (s.focus === null) p.delete("focus");
  else p.set("focus", String(s.focus));
  return p;
}

/** Puts `key` on tile `index`; if it was on another tile, the two swap, so a camera is never shown twice. */
export function assign(tiles: (string | null)[], index: number, key: string | null): (string | null)[] {
  const out = [...tiles];
  const from = key ? out.indexOf(key) : -1;
  if (from >= 0 && from !== index) out[from] = out[index] ?? null;
  out[index] = key;
  return out;
}

export function swap(tiles: (string | null)[], a: number, b: number): (string | null)[] {
  const out = [...tiles];
  [out[a], out[b]] = [out[b] ?? null, out[a] ?? null];
  return out;
}

export type TilePolicy = {
  /** Live video may play (a feed); otherwise the newest still is shown. */
  video: boolean;
  /** Full-size stills rather than 480-pixel previews. */
  full: boolean;
  /** How often a still is replaced by a newer one. */
  refreshMs: number;
};

/**
 * Bandwidth follows size: with up to four tiles each may play live; with more, only the focused (or the large
 * 1+5) tile plays, and the others show previews refreshed less often the more there are.
 */
export function tilePolicy(layout: LayoutId, index: number, focus: number | null): TilePolicy {
  const n = tileCount(layout);
  const big = focus === index || (layout === "1+5" && index === 0) || n === 1;
  if (big) return { video: true, full: true, refreshMs: 15_000 };
  if (focus !== null) return { video: false, full: false, refreshMs: 60_000 };
  if (n <= 4) return { video: true, full: false, refreshMs: 15_000 };
  return { video: false, full: false, refreshMs: n <= 9 ? 30_000 : 60_000 };
}

/** The still to show: the newest, but no more often than every refreshMs. */
export function heldStill(shown: { sha: string; at: number } | null, newest: string | null, now: number, refreshMs: number): { sha: string; at: number } | null {
  if (!newest) return shown;
  if (!shown) return { sha: newest, at: now };
  if (shown.sha === newest || now - shown.at < refreshMs) return shown;
  return { sha: newest, at: now };
}
