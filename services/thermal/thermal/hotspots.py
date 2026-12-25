"""Hotspot imports: a FIRMS CSV file uploaded by a person (the air-gapped way), or the optional online fetcher, which
asks the FIRMS area API for each volcano's box every few hours. The fetcher is off unless THERMAL_FIRMS_FETCH=on
and a MAP key file is given; the key is never logged."""

from __future__ import annotations

import logging
import math
import threading
import urllib.error
import urllib.request
from dataclasses import dataclass, field
from typing import Any

from . import firms
from .cameras import World
from .settings import VOLCANO, volcano_tuning
from .store import ImportRow, Store, new_id, now_utc

LOG = logging.getLogger("thermal.hotspots")
FIRMS_URL = "https://firms.modaps.eosdis.nasa.gov/api/area/csv"
SOURCES = ("VIIRS_SNPP_NRT", "VIIRS_NOAA20_NRT", "VIIRS_NOAA21_NRT", "MODIS_NRT")


def import_csv(
    store: Store, world: World, text: str, filename: str, origin: str, by: str, dry_run: bool = False
) -> dict[str, Any]:
    """Parse, match and (unless dry_run) store the records of a FIRMS CSV; the import's summary."""
    parsed = firms.parse(text)
    vols, _ = world.snapshot()
    tunings = {k: volcano_tuning(k, e.doc) for k, e in store.settings_current(VOLCANO).items()}
    iid = new_id("imp")
    matched = firms.match(parsed.records, vols, tunings, iid)
    inserted = 0 if dry_run else store.put_hotspots(matched)
    row = ImportRow(
        iid,
        origin,
        filename[:200],
        parsed.rows,
        len(matched),
        inserted,
        0 if dry_run else len(matched) - inserted,
        parsed.rejected,
        parsed.errors,
        by,
        now_utc(),
    )
    if not dry_run and parsed.rows:
        store.put_import(row)
    by_volcano: dict[str, int] = {}
    for h in matched:
        by_volcano[h.volcano] = by_volcano.get(h.volcano, 0) + 1
    return {**import_out(row), "dry_run": dry_run, "by_volcano": by_volcano}


def import_out(r: ImportRow) -> dict[str, Any]:
    """The API form of an import."""
    return {
        "id": r.id,
        "origin": r.origin,
        "filename": r.filename,
        "rows": r.rows,
        "matched": r.matched,
        "inserted": r.inserted,
        "duplicates": r.duplicates,
        "rejected": r.rejected,
        "errors": r.errors,
        "created_by": r.created_by,
        "created_at": r.created_at.isoformat().replace("+00:00", "Z"),
    }


def bbox(lon: float, lat: float, radius_km: float) -> tuple[float, float, float, float]:
    """West, south, east, north around a point."""
    dlat = radius_km / 111.32
    dlon = radius_km / (111.32 * max(0.1, math.cos(math.radians(lat))))
    return lon - dlon, lat - dlat, lon + dlon, lat + dlat


@dataclass
class Fetcher:
    """The optional online fetcher."""

    store: Store
    world: World
    key: str
    base_url: str = FIRMS_URL
    sources: tuple[str, ...] = SOURCES
    days: int = 2
    timeout: float = 60.0
    last: dict[str, Any] = field(default_factory=dict)
    _lock: threading.Lock = field(default_factory=threading.Lock)

    def url(self, source: str, box: tuple[float, float, float, float]) -> str:
        """The area request (the key is part of the path, as the API wants it)."""
        area = ",".join(f"{v:.4f}" for v in box)
        return f"{self.base_url.rstrip('/')}/{self.key}/{source}/{area}/{self.days}"

    def run_once(self) -> dict[str, Any]:
        """Fetch every source for every volcano; the totals."""
        vols, _ = self.world.snapshot()
        rows = inserted = 0
        errors: list[str] = []
        for vid, v in sorted(vols.items()):
            t = self.world.volcano_tuning(vid)
            box = bbox(v.lon, v.lat, t.radius_km)
            for src in self.sources:
                try:
                    req = urllib.request.Request(self.url(src, box), headers={"Accept": "text/csv"})
                    with urllib.request.urlopen(req, timeout=self.timeout) as r:
                        text = r.read().decode("utf-8", "replace")
                except (urllib.error.URLError, OSError) as e:
                    errors.append(f"{vid} {src}: {type(e).__name__}")
                    continue
                out = import_csv(self.store, self.world, text, f"firms:{src}:{vid}", "fetch", "service:thermal")
                rows += int(out["rows"])
                inserted += int(out["inserted"])
        total: dict[str, Any] = {"rows": rows, "inserted": inserted, "errors": errors}
        with self._lock:
            self.last = {**total, "at": now_utc().isoformat().replace("+00:00", "Z")}
        if errors:
            LOG.warning("FIRMS fetch incomplete", extra={"errors": errors[:5]})
        return total
