"""InSAR products processed elsewhere (LiCSAR interferograms, LiCSBAS cumulative displacement exported per epoch,
velocity maps), imported in batches as GeoTIFFs on a geographic WGS 84 grid.

An import is one GeoTIFF or a ZIP of them on the same grid; each file's name gives its date (YYYYMMDD) or the two
dates of an interferogram (YYYYMMDD_YYYYMMDD). The originals go to object storage with a reduced grid (at most
GRID_MAX cells on the long side, block means) that the console draws and that profiles and point series are read
from; the database keeps the metadata.
"""

from __future__ import annotations

import io
import re
import threading
import warnings
import zipfile
from collections import OrderedDict
from dataclasses import dataclass
from datetime import date, datetime
from typing import Any

import numpy as np
from numpy.typing import NDArray

from .cameras import haversine_km
from .objstore import Objects
from .store import Dataset, Epoch, Store, new_id, now_utc

GRID_MAX = 256
MAX_FILES = 400
KINDS = ("displacement", "interferogram", "velocity", "coherence")
UNITS = ("mm", "cm", "m", "rad", "mm/yr", "")
DIRECTIONS = ("ascending", "descending", "")
_PAIR = re.compile(r"(?<!\d)(\d{8})[_-](\d{8})(?!\d)")
_ONE = re.compile(r"(?<!\d)(\d{8})(?!\d)")


class InsarError(ValueError):
    """An import that cannot be read (400)."""


@dataclass(frozen=True)
class Raster:
    """One GeoTIFF band on a geographic grid: values (NaN for no data), the north-west corner and the cell size."""

    values: NDArray[np.float32]
    west: float
    north: float
    dx: float
    dy: float

    @property
    def bbox(self) -> tuple[float, float, float, float]:
        """West, south, east, north."""
        h, w = self.values.shape
        return self.west, self.north - h * self.dy, self.west + w * self.dx, self.north


def _geokeys(keys: Any) -> dict[int, int]:  # noqa: ANN401
    if not keys or len(keys) < 4:
        return {}
    out = {}
    for i in range(int(keys[3])):
        k, loc, _, v = keys[4 + i * 4 : 8 + i * 4]
        if loc == 0:
            out[int(k)] = int(v)
    return out


def read_geotiff(data: bytes, name: str = "") -> Raster:
    """The first band of a single-band GeoTIFF on a geographic grid; InsarError otherwise."""
    from PIL import Image, UnidentifiedImageError

    try:
        img = Image.open(io.BytesIO(data))
        img.load()
    except (UnidentifiedImageError, OSError) as e:
        raise InsarError(f"{name}: not a readable TIFF ({e})") from e
    if img.mode not in ("F", "I", "I;16", "I;16S", "I;16B", "L"):
        raise InsarError(f"{name}: expected one band of numbers, got {img.mode}")
    tags: Any = getattr(img, "tag_v2", None) or {}
    scale, tie = tags.get(33550), tags.get(33922)
    if not scale or not tie or len(tie) < 6:
        raise InsarError(f"{name}: no georeferencing (ModelPixelScale and ModelTiepoint)")
    gk = _geokeys(tags.get(34735))
    if gk.get(1024, 2) != 2 or gk.get(2048, 4326) not in (4326, 4979):
        raise InsarError(f"{name}: the grid must be geographic WGS 84 (EPSG:4326)")
    vals = np.array(img, dtype=np.float32)
    nodata = tags.get(42113)
    if nodata not in (None, ""):
        try:
            nd = float(str(nodata).strip("\x00 "))
        except ValueError:
            nd = float("nan")
        if np.isfinite(nd):
            vals[vals == nd] = np.nan
    vals[~np.isfinite(vals)] = np.nan
    dx, dy = float(scale[0]), float(scale[1])
    i0, j0, x0, y0 = float(tie[0]), float(tie[1]), float(tie[3]), float(tie[4])
    west, north = x0 - i0 * dx, y0 + j0 * dy
    if gk.get(1025) == 2:
        west, north = west - dx / 2, north + dy / 2
    if not (-180 <= west <= 360 and -90 <= north <= 90 and 0 < dx < 5 and 0 < dy < 5):
        raise InsarError(f"{name}: the georeferencing is not in degrees")
    return Raster(vals, west, north, dx, dy)


def write_geotiff(values: NDArray[np.float32], west: float, north: float, dx: float, dy: float) -> bytes:
    """A float32 GeoTIFF on a geographic grid (NaN as no data), as a processor would write it (tests, samples)."""
    from PIL import Image, TiffImagePlugin

    ifd = TiffImagePlugin.ImageFileDirectory_v2()
    ifd[33550] = (dx, dy, 0.0)
    ifd.tagtype[33550] = 12
    ifd[33922] = (0.0, 0.0, 0.0, west, north, 0.0)
    ifd.tagtype[33922] = 12
    ifd[34735] = (1, 1, 0, 3, 1024, 0, 1, 2, 1025, 0, 1, 1, 2048, 0, 1, 4326)
    ifd.tagtype[34735] = 3
    ifd[42113] = "nan"
    ifd.tagtype[42113] = 2
    buf = io.BytesIO()
    Image.fromarray(values.astype(np.float32)).save(buf, format="TIFF", tiffinfo=ifd, compression="tiff_adobe_deflate")
    return buf.getvalue()


def reduce(values: NDArray[np.float32], limit: int = GRID_MAX) -> NDArray[np.float32]:
    """Block means (ignoring no data) down to at most limit cells on the long side."""
    h, w = values.shape
    f = max(1, -(-max(h, w) // limit))
    if f == 1:
        return values.astype(np.float32)
    hh, ww = -(-h // f) * f, -(-w // f) * f
    pad = np.full((hh, ww), np.nan, dtype=np.float32)
    pad[:h, :w] = values
    blocks = pad.reshape(hh // f, f, ww // f, f)
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", RuntimeWarning)
        out: NDArray[np.float32] = np.nanmean(blocks, axis=(1, 3)).astype(np.float32)
    return out


def dates_of(name: str) -> tuple[date | None, date] | None:
    """The (primary, date) a file's name gives: two dates for an interferogram, one for an epoch."""
    base = name.rsplit("/", 1)[-1]
    m = _PAIR.search(base)
    try:
        if m:
            return datetime.strptime(m[1], "%Y%m%d").date(), datetime.strptime(m[2], "%Y%m%d").date()
        m = _ONE.search(base)
        if m:
            return None, datetime.strptime(m[1], "%Y%m%d").date()
    except ValueError:
        return None
    return None


def files_of(name: str, data: bytes) -> list[tuple[str, bytes]]:
    """The GeoTIFFs in an upload: the file itself, or every .tif in a ZIP."""
    if data[:4] == b"PK\x03\x04":
        try:
            zf = zipfile.ZipFile(io.BytesIO(data))
        except zipfile.BadZipFile as e:
            raise InsarError(f"{name}: not a readable ZIP") from e
        members = [m for m in zf.infolist() if not m.is_dir() and m.filename.lower().endswith((".tif", ".tiff"))]
        if not members:
            raise InsarError(f"{name}: the ZIP holds no GeoTIFF")
        if len(members) > MAX_FILES:
            raise InsarError(f"{name}: at most {MAX_FILES} GeoTIFFs per import")
        return [(m.filename, zf.read(m)) for m in members]
    return [(name, data)]


def _stats(v: NDArray[np.float32]) -> tuple[float | None, float | None, float | None, float | None, float]:
    ok = v[np.isfinite(v)]
    if ok.size == 0:
        return None, None, None, None, 0.0
    p02, p98 = np.percentile(ok, [2, 98])
    return float(np.min(ok)), float(np.max(ok)), float(p02), float(p98), round(ok.size / v.size, 4)


def import_files(
    store: Store,
    objects: Objects,
    upload_name: str,
    data: bytes,
    meta: dict[str, Any],
    by: str,
) -> tuple[Dataset, list[Epoch]]:
    """Read, check and store an upload as one dataset."""
    files = files_of(upload_name, data)
    rasters = []
    for fname, b in files:
        d = dates_of(fname)
        if d is None:
            if len(files) == 1 and meta.get("date"):
                d = (None, meta["date"])
            else:
                raise InsarError(f"{fname}: the file name gives no date (YYYYMMDD or YYYYMMDD_YYYYMMDD)")
        rasters.append((fname, d, b, read_geotiff(b, fname)))
    first = rasters[0][3]
    for fname, _, _, r in rasters[1:]:
        if r.values.shape != first.values.shape or not np.allclose(
            [r.west, r.north, r.dx, r.dy], [first.west, first.north, first.dx, first.dy], rtol=0, atol=1e-9
        ):
            raise InsarError(f"{fname}: not on the same grid as {rasters[0][0]}")
    rasters.sort(key=lambda x: (x[1][1], x[1][0] or date.min))
    did = new_id("insar")
    h, w = first.values.shape
    west, south, east, north = first.bbox
    epochs = []
    grid_shape = (0, 0)
    for i, (fname, (d0, d1), b, r) in enumerate(rasters):
        g = reduce(r.values)
        grid_shape = g.shape
        safe = re.sub(r"[^A-Za-z0-9._-]", "_", fname.rsplit("/", 1)[-1])[:100]
        rkey, gkey = f"insar/{did}/{i:04d}-{safe}", f"insar/{did}/{i:04d}.grid"
        objects.put(rkey, b, "image/tiff")
        objects.put(gkey, g.astype("<f4").tobytes())
        mn, mx, p02, p98 = _stats(g)[:4]
        epochs.append(Epoch(did, i, d0, d1, rkey, gkey, mn, mx, p02, p98, _stats(r.values)[4]))
    ds = Dataset(
        did,
        meta["volcano"],
        meta["title"] or upload_name,
        meta["kind"],
        meta["unit"],
        meta["direction"],
        meta.get("heading_deg"),
        meta.get("incidence_deg"),
        west,
        south,
        east,
        north,
        w,
        h,
        grid_shape[1],
        grid_shape[0],
        meta.get("notes", ""),
        upload_name,
        by,
        now_utc(),
    )
    store.put_dataset(ds, epochs)
    return ds, epochs


class Grids:
    """Reduced grids read from object storage, the most recent kept in memory."""

    def __init__(self, objects: Objects, keep: int = 64) -> None:
        self.objects, self.keep = objects, keep
        self._cache: OrderedDict[str, NDArray[np.float32]] = OrderedDict()
        self._lock = threading.Lock()

    def get(self, ds: Dataset, e: Epoch) -> NDArray[np.float32]:
        """The epoch's grid (rows north to south)."""
        with self._lock:
            if e.grid_key in self._cache:
                self._cache.move_to_end(e.grid_key)
                return self._cache[e.grid_key]
        g = np.frombuffer(self.objects.get(e.grid_key), dtype="<f4").reshape(ds.grid_height, ds.grid_width)
        with self._lock:
            self._cache[e.grid_key] = g
            while len(self._cache) > self.keep:
                self._cache.popitem(last=False)
        return g


def cell(ds: Dataset, lon: float, lat: float) -> tuple[int, int] | None:
    """The grid cell (row, column) holding a position, or None outside the grid."""
    if not (ds.west <= lon < ds.east and ds.south < lat <= ds.north):
        return None
    c = int((lon - ds.west) / (ds.east - ds.west) * ds.grid_width)
    r = int((ds.north - lat) / (ds.north - ds.south) * ds.grid_height)
    return min(r, ds.grid_height - 1), min(c, ds.grid_width - 1)


def value_at(g: NDArray[np.float32], rc: tuple[int, int] | None, half: int = 1) -> float | None:
    """The median of the valid cells around a cell (3 × 3 by default)."""
    if rc is None:
        return None
    r, c = rc
    win = g[max(0, r - half) : r + half + 1, max(0, c - half) : c + half + 1]
    ok = win[np.isfinite(win)]
    return float(np.median(ok)) if ok.size else None


def profile(
    ds: Dataset, grids: list[NDArray[np.float32]], a: tuple[float, float], b: tuple[float, float], n: int
) -> dict[str, Any]:
    """Values along the line from a to b (lon, lat) at n points, for every epoch."""
    lons, lats = np.linspace(a[0], b[0], n), np.linspace(a[1], b[1], n)
    cells = [cell(ds, float(x), float(y)) for x, y in zip(lons, lats, strict=True)]
    dist = [round(haversine_km(a[0], a[1], float(x), float(y)), 4) for x, y in zip(lons, lats, strict=True)]
    return {
        "distance_km": dist,
        "lon": [round(float(x), 6) for x in lons],
        "lat": [round(float(y), 6) for y in lats],
        "values": [[_r(g[rc] if rc else None) for rc in cells] for g in grids],
    }


def _r(v: Any) -> float | None:  # noqa: ANN401
    if v is None:
        return None
    f = float(v)
    return round(f, 4) if np.isfinite(f) else None


def grid_out(g: NDArray[np.float32]) -> list[float | None]:
    """A grid row by row, no data as null, values to four significant decimals."""
    return [_r(x) for x in g.ravel()]
