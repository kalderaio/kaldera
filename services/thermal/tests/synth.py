"""A small synthetic platform: one volcano, a thermal camera whose frames carry a warming dome, and FIRMS records."""

from __future__ import annotations

import hashlib
from collections.abc import Iterable, Iterator
from datetime import datetime, timedelta, timezone
from typing import Any

import numpy as np
from numpy.typing import NDArray

from thermal.frames import encode_palette_jpeg

T0 = datetime(2026, 11, 1, tzinfo=timezone.utc)
VOLCANO = {"id": "testvolcano", "lon": 100.0, "lat": -7.0}
THERMAL = "FDSN:XX_ST01_CM_Y_I_T"
VISIBLE = "FDSN:XX_ST01_CM_Y_I_V"
H, W = 60, 80
DOME = [[0.4, 0.4], [0.6, 0.4], [0.6, 0.6], [0.4, 0.6]]


def scene(i: int, dome_c: float) -> NDArray[np.float32]:
    """A cool slope with a dome in the middle at dome_c, and a little noise."""
    rng = np.random.default_rng(i)
    t = np.full((H, W), 20.0, dtype=np.float32) + rng.normal(0, 0.3, (H, W)).astype(np.float32)
    t[26:34, 34:46] = dome_c
    return t


class FakePlatform:
    """The data API and registry as the service sees them: frames every 10 minutes, the dome hot after frame 30."""

    def __init__(self, frames: int = 40, hot_from: int = 30) -> None:
        self.files: list[dict[str, Any]] = []
        self.content: dict[str, bytes] = {}
        for i in range(frames):
            dome = 150.0 + (i % 3) if i < hot_from else 320.0
            data = encode_palette_jpeg(scene(i, dome), 0.0, 400.0)
            sha = hashlib.sha256(data).hexdigest()
            self.content[sha] = data
            self.files.append({"sid": THERMAL, "start": T0 + timedelta(minutes=10 * i), "sha256": sha})

    def network(self) -> dict[str, Any]:
        """One volcano, its station site."""
        return {
            "volcanoes": [
                {
                    "id": VOLCANO["id"],
                    "display_name": "Test volcano",
                    "placement": {"kind": "geo", "lon": VOLCANO["lon"], "lat": VOLCANO["lat"]},
                },
                {"id": "unplaced", "display_name": "No position", "placement": {"kind": "room"}},
            ],
            "sites": [{"id": "site-st01", "code": "ST01", "monitors": ["testvolcano"]}],
        }

    def segment_streams(self, kinds: Iterable[str] = ()) -> list[Any]:
        """A thermal and a visible camera."""
        return [
            {
                "sid": THERMAL,
                "station": "ST01",
                "kind": "image",
                "format": "jpeg",
                "segment_seconds": 600,
                "sensor": "Crater camera, thermal",
            },
            {
                "sid": VISIBLE,
                "station": "ST01",
                "kind": "image",
                "format": "jpeg",
                "segment_seconds": 30,
                "sensor": "Crater camera, visible",
            },
        ]

    def segments(self, sids: str | Iterable[str], start: datetime, end: datetime) -> Iterator[Any]:
        """Files in [start, end)."""
        ids = {sids} if isinstance(sids, str) else set(sids)
        for f in self.files:
            if f["sid"] in ids and start <= f["start"] < end:
                yield f

    def segment_content(self, sid: str, sha256: str, thumbnail: bool = False) -> bytes:
        """A file's bytes."""
        return self.content[sha256]


MODIS_HEAD = "latitude,longitude,brightness,scan,track,acq_date,acq_time,satellite,instrument,confidence,version,"
VIIRS_HEAD = "latitude,longitude,bright_ti4,scan,track,acq_date,acq_time,satellite,instrument,confidence,version,"
MODIS_CSV = (
    MODIS_HEAD
    + """bright_t31,frp,daynight
-7.001,100.002,330.5,1.0,1.0,2026-11-01,0215,A,MODIS,85,6.1NRT,295.1,25.5,D
-7.004,100.001,318.0,1.0,1.0,2026-11-01,0215,A,MODIS,60,6.1NRT,294.0,10.0,D
-7.002,100.003,305.0,1.0,1.0,2026-11-01,0215,A,MODIS,20,6.1NRT,293.0,3.0,D
-8.500,101.500,340.0,1.0,1.0,2026-11-01,0215,A,MODIS,90,6.1NRT,295.0,40.0,D
"""
)

VIIRS_CSV = (
    VIIRS_HEAD
    + """bright_ti5,frp,daynight
-7.0005,100.0004,367.0,0.39,0.36,2026-11-02,1806,N,VIIRS,h,2.0NRT,290.0,60.2,N
-7.0010,100.0010,340.1,0.39,0.36,2026-11-02,1806,N,VIIRS,n,2.0NRT,289.0,12.3,N
-7.0010,100.0010,bad,0.39,0.36,2026-11-02,1806,N,VIIRS,n,2.0NRT,289.0,12.3,N
"""
)
