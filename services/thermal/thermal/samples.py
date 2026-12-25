"""Synthetic sample files around a position: a FIRMS CSV and a LiCSBAS-style ZIP of uplift GeoTIFFs."""

from __future__ import annotations

import io
import zipfile
from datetime import date, datetime, timedelta

import numpy as np
from numpy.typing import NDArray

from .insar import write_geotiff

FIRMS_HEAD = (
    "latitude,longitude,bright_ti4,scan,track,acq_date,acq_time,satellite,instrument,confidence,version,"
    "bright_ti5,frp,daynight"
)


def firms_csv(lon: float, lat: float, now: datetime, days: int = 10) -> str:
    """VIIRS-style rows: a night overpass a day for days, growing toward now, one pixel 30 km away."""
    rows = [FIRMS_HEAD]
    rng = np.random.default_rng(15)
    for d in range(days, -1, -1):
        at = now - timedelta(days=d, hours=2)
        pixels = 1 + (days - d) // 4
        for p in range(pixels):
            frp = round(4.0 + (days - d) * 2.5 + float(rng.uniform(0, 3)) + p * 1.5, 2)
            dy, dx = float(rng.normal(0, 0.002)), float(rng.normal(0, 0.002))
            rows.append(
                f"{lat + dy:.5f},{lon + dx:.5f},{330 + frp:.1f},0.39,0.36,{at:%Y-%m-%d},{at:%H%M},N,VIIRS,"
                f"{'h' if frp > 15 else 'n'},2.0NRT,290.0,{frp},N"
            )
    far = now - timedelta(hours=5)
    rows.append(f"{lat + 0.27:.5f},{lon:.5f},335.0,0.39,0.36,{far:%Y-%m-%d},{far:%H%M},N,VIIRS,n,2.0NRT,290.0,8.0,N")
    return "\n".join(rows) + "\n"


def uplift(mm: float, n: int) -> NDArray[np.float32]:
    """A bell of uplift centred on the grid with a little noise, and a no-data corner (a water body)."""
    y, x = np.mgrid[0:n, 0:n]
    rng = np.random.default_rng(int(mm * 10) + n)
    v = mm * np.exp(-(((x - n / 2) ** 2 + (y - n * 0.45) ** 2) / (2 * (n / 7) ** 2))) + rng.normal(0, 0.4, (n, n))
    out: NDArray[np.float32] = v.astype(np.float32)
    out[: n // 8, : n // 8] = np.nan
    return out


def insar_zip(lon: float, lat: float, start: date, epochs: int = 8, n: int = 120, span_deg: float = 0.12) -> bytes:
    """Cumulative displacement epochs every 12 days on a grid centred on the position."""
    d = span_deg / n
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        for i in range(epochs):
            when = start + timedelta(days=12 * i)
            tif = write_geotiff(uplift(3.0 * i, n), lon - span_deg / 2, lat + span_deg / 2, d, d)
            z.writestr(f"{when:%Y%m%d}.tif", tif)
    return buf.getvalue()
