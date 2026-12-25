"""InSAR GeoTIFF reading, imports (single file and ZIP time series), reduced grids, profiles and point series, on a
small synthetic Mogi-like uplift generated here."""

from __future__ import annotations

import io
import zipfile
from datetime import date

import numpy as np
import pytest
from numpy.typing import NDArray

from thermal import insar
from thermal.objstore import MemoryObjects
from thermal.store import MemoryStore

WEST, NORTH, D = 99.95, -6.95, 0.001


def uplift(mm: float, n: int = 100) -> NDArray[np.float32]:
    """A bell of uplift centred on the grid, with a no-data corner."""
    y, x = np.mgrid[0:n, 0:n]
    v: NDArray[np.float32] = (mm * np.exp(-(((x - n / 2) ** 2 + (y - n / 2) ** 2) / (2 * (n / 8) ** 2)))).astype(
        np.float32
    )
    v[:5, :5] = np.nan
    return v


def tif(mm: float, n: int = 100, west: float = WEST) -> bytes:
    return insar.write_geotiff(uplift(mm, n), west, NORTH, D, D)


def zipped(files: dict[str, bytes]) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        for k, v in files.items():
            z.writestr(k, v)
    return buf.getvalue()


META = {
    "volcano": "testvolcano",
    "title": "",
    "kind": "displacement",
    "unit": "mm",
    "direction": "descending",
    "heading_deg": -169.0,
    "incidence_deg": 39.0,
    "notes": "",
}


def test_read_geotiff_georeferencing_and_nodata() -> None:
    r = insar.read_geotiff(tif(30.0), "a.tif")
    assert (
        r.values.shape == (100, 100) and np.isnan(r.values[0, 0]) and float(np.nanmax(r.values)) == pytest.approx(30.0)
    )
    w, s, e, n = r.bbox
    assert (w, n) == (WEST, NORTH) and e == pytest.approx(WEST + 0.1) and s == pytest.approx(NORTH - 0.1)
    with pytest.raises(insar.InsarError, match="readable"):
        insar.read_geotiff(b"nope", "x.tif")


def test_projected_grid_is_refused() -> None:
    from PIL import Image, TiffImagePlugin

    ifd = TiffImagePlugin.ImageFileDirectory_v2()
    ifd[33550] = (30.0, 30.0, 0.0)
    ifd.tagtype[33550] = 12
    ifd[33922] = (0.0, 0.0, 0.0, 430000.0, 9230000.0, 0.0)
    ifd.tagtype[33922] = 12
    ifd[34735] = (1, 1, 0, 2, 1024, 0, 1, 1, 3072, 0, 1, 32749)
    ifd.tagtype[34735] = 3
    buf = io.BytesIO()
    Image.fromarray(np.zeros((4, 4), dtype=np.float32)).save(buf, format="TIFF", tiffinfo=ifd)
    with pytest.raises(insar.InsarError, match="geographic"):
        insar.read_geotiff(buf.getvalue(), "utm.tif")


def test_dates_from_names() -> None:
    assert insar.dates_of("cum/20240113.geo.tif") == (None, date(2024, 1, 13))
    assert insar.dates_of("20240101_20240113.geo.unw.tif") == (date(2024, 1, 1), date(2024, 1, 13))
    assert insar.dates_of("velocity.tif") is None


def test_reduce_block_means() -> None:
    g = insar.reduce(uplift(10.0, 600))
    assert g.shape == (200, 200) and float(np.nanmax(g)) == pytest.approx(10.0, abs=0.1)
    assert insar.reduce(np.ones((10, 10), dtype=np.float32)).shape == (10, 10)


def test_import_time_series_profile_and_point() -> None:
    store, objects = MemoryStore(), MemoryObjects()
    files = {
        "cum/20240125.tif": tif(30.0),
        "cum/20240101.tif": tif(0.0),
        "cum/20240113.tif": tif(15.0),
        "README.txt": b"x",
    }
    ds, epochs = insar.import_files(store, objects, "licsbas.zip", zipped(files), META, "analyst")
    assert [e.date.isoformat() for e in epochs] == ["2024-01-01", "2024-01-13", "2024-01-25"]
    assert (ds.width, ds.height, ds.grid_width, ds.grid_height) == (100, 100, 100, 100)
    assert epochs[2].max == pytest.approx(30.0) and 0.99 < epochs[2].valid < 1 and len(objects.data) == 6
    grids = insar.Grids(objects)
    gs = [grids.get(ds, e) for e in epochs]
    centre = insar.cell(ds, WEST + 0.05, NORTH - 0.05)
    assert centre == (50, 50) and insar.value_at(gs[2], centre) == pytest.approx(30.0, abs=0.5)
    assert insar.cell(ds, 0.0, 0.0) is None and insar.value_at(gs[0], None) is None
    p = insar.profile(ds, gs, (WEST + 0.001, NORTH - 0.05), (WEST + 0.099, NORTH - 0.05), 51)
    assert (
        len(p["values"]) == 3 and len(p["distance_km"]) == 51 and p["distance_km"][-1] == pytest.approx(10.8, abs=0.2)
    )
    mid = p["values"][2][25]
    assert mid is not None and mid > 25 and p["values"][2][0] < 1 and p["values"][0][25] == 0
    assert len(insar.grid_out(gs[0])) == 10_000 and insar.grid_out(gs[0])[0] is None


def test_import_refuses_mixed_grids_and_dateless_series() -> None:
    store, objects = MemoryStore(), MemoryObjects()
    with pytest.raises(insar.InsarError, match="same grid"):
        insar.import_files(
            store, objects, "x.zip", zipped({"20240101.tif": tif(1), "20240113.tif": tif(1, west=100.2)}), META, "a"
        )
    with pytest.raises(insar.InsarError, match="no date"):
        insar.import_files(store, objects, "x.zip", zipped({"a.tif": tif(1), "b.tif": tif(1)}), META, "a")
    ds, epochs = insar.import_files(
        store, objects, "velocity.tif", tif(5), {**META, "date": date(2024, 6, 1), "kind": "velocity"}, "a"
    )
    assert len(epochs) == 1 and epochs[0].date == date(2024, 6, 1) and ds.title == "velocity.tif"
    with pytest.raises(insar.InsarError, match="no GeoTIFF"):
        insar.import_files(store, objects, "x.zip", zipped({"a.txt": b"x"}), META, "a")
