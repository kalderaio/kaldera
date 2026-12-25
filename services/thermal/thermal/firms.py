"""Satellite active-fire records in the FIRMS CSV format (MODIS and VIIRS), matched to volcanoes, and the volcanic
radiative power they add up to.

A record belongs to the nearest volcano whose search radius holds it and whose confidence floor it passes. The VRP
of an overpass is the sum of its pixels' fire radiative power; the radiated energy is the trapezoid integral of the
daily peak VRP over time.
"""

from __future__ import annotations

import csv
import hashlib
import io
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from typing import Any

from .cameras import Volcano, haversine_km
from .settings import CONFIDENCE, VolcanoTuning
from .store import Hotspot

MAX_ERRORS = 20
SATELLITES = {
    "T": "Terra",
    "A": "Aqua",
    "N": "Suomi NPP",
    "1": "NOAA-20",
    "N20": "NOAA-20",
    "2": "NOAA-21",
    "N21": "NOAA-21",
}


@dataclass
class Parsed:
    """The records a file gave, and why the others were refused."""

    records: list[dict[str, Any]] = field(default_factory=list)
    rows: int = 0
    rejected: int = 0
    errors: list[str] = field(default_factory=list)

    def refuse(self, line: int, why: str) -> None:
        """Count a refused row, keeping the first reasons."""
        self.rejected += 1
        if len(self.errors) < MAX_ERRORS:
            self.errors.append(f"line {line}: {why}")


def confidence_class(raw: str, instrument: str) -> str:
    """low, nominal or high: VIIRS gives l/n/h, MODIS a percentage."""
    r = raw.strip().lower()
    if r in ("l", "low"):
        return "low"
    if r in ("n", "nominal"):
        return "nominal"
    if r in ("h", "high"):
        return "high"
    try:
        pct = float(r)
    except ValueError:
        return "nominal" if instrument == "VIIRS" else "low"
    return "low" if pct < 30 else "nominal" if pct < 80 else "high"


def _num(row: dict[str, str], *keys: str) -> float | None:
    for k in keys:
        v = (row.get(k) or "").strip()
        if v:
            return float(v)
    return None


def parse(text: str) -> Parsed:
    """Every record of a FIRMS CSV (MODIS or VIIRS columns, archive or near-real-time)."""
    out = Parsed()
    reader = csv.DictReader(io.StringIO(text.lstrip("﻿")))
    cols = {c.strip().lower() for c in reader.fieldnames or []}
    missing = {"latitude", "longitude", "acq_date", "acq_time"} - cols
    if missing:
        out.errors.append(f"not a FIRMS file: missing columns {', '.join(sorted(missing))}")
        return out
    for i, raw in enumerate(reader, start=2):
        out.rows += 1
        row = {(k or "").strip().lower(): (v or "").strip() for k, v in raw.items()}
        try:
            lat, lon = float(row["latitude"]), float(row["longitude"])
            if not (-90 <= lat <= 90 and -180 <= lon <= 180):
                raise ValueError("position out of range")
            hhmm = row["acq_time"].replace(":", "").zfill(4)
            at = datetime.strptime(f"{row['acq_date']} {hhmm}", "%Y-%m-%d %H%M").replace(tzinfo=timezone.utc)
            instrument = (row.get("instrument") or ("VIIRS" if "bright_ti4" in row else "MODIS")).upper()
            if instrument not in ("MODIS", "VIIRS"):
                raise ValueError(f"unknown instrument {instrument}")
            sat = row.get("satellite") or ""
            out.records.append(
                {
                    "lat": lat,
                    "lon": lon,
                    "at": at,
                    "source": instrument,
                    "satellite": SATELLITES.get(sat.upper(), sat) or instrument,
                    "brightness_k": _num(row, "bright_ti4", "brightness"),
                    "frp_mw": _num(row, "frp"),
                    "confidence": confidence_class(row.get("confidence") or "", instrument),
                    "daynight": (row.get("daynight") or "")[:1].upper(),
                }
            )
        except (KeyError, ValueError) as e:
            out.refuse(i, str(e))
    return out


def hotspot_id(r: dict[str, Any]) -> str:
    """Stable across imports of the same record (an overlapping file adds nothing twice)."""
    key = f"{r['source']}|{r['satellite']}|{r['at'].isoformat()}|{r['lat']:.4f}|{r['lon']:.4f}"
    return "hs-" + hashlib.sha256(key.encode()).hexdigest()[:16]


def match(
    records: list[dict[str, Any]], volcanoes: dict[str, Volcano], tunings: dict[str, VolcanoTuning], import_id: str
) -> list[Hotspot]:
    """The records within a volcano's radius (the nearest such volcano) that pass its confidence floor."""
    out = []
    for r in records:
        best: tuple[float, str] | None = None
        for vid, v in volcanoes.items():
            t = tunings.get(vid) or VolcanoTuning(vid)
            d = haversine_km(v.lon, v.lat, r["lon"], r["lat"])
            if d > t.radius_km or CONFIDENCE.index(r["confidence"]) < CONFIDENCE.index(t.min_confidence):
                continue
            if best is None or d < best[0]:
                best = (d, vid)
        if best is None:
            continue
        out.append(
            Hotspot(
                hotspot_id(r),
                best[1],
                r["source"],
                r["satellite"],
                r["at"],
                r["lat"],
                r["lon"],
                round(best[0], 3),
                r["brightness_k"],
                r["frp_mw"],
                r["confidence"],
                r["daynight"],
                import_id,
            )
        )
    return out


def overpasses(hotspots: list[Hotspot]) -> list[dict[str, Any]]:
    """One row per overpass (satellite and time): its pixel count, summed FRP (the VRP) and hottest pixel."""
    groups: dict[tuple[str, datetime], list[Hotspot]] = defaultdict(list)
    for h in hotspots:
        groups[(h.satellite, h.acquired_at)].append(h)
    out = []
    for (sat, at), hs in sorted(groups.items(), key=lambda kv: kv[0][1]):
        frp = [h.frp_mw for h in hs if h.frp_mw is not None]
        out.append(
            {
                "at": at,
                "satellite": sat,
                "source": hs[0].source,
                "pixels": len(hs),
                "vrp_mw": round(sum(frp), 3) if frp else None,
                "max_frp_mw": round(max(frp), 3) if frp else None,
                "max_brightness_k": max((h.brightness_k for h in hs if h.brightness_k is not None), default=None),
            }
        )
    return out


def daily(passes: list[dict[str, Any]], start: datetime, end: datetime) -> list[dict[str, Any]]:
    """Per UTC day: overpasses with hotspots, peak and mean VRP, and the radiated energy so far (joules)."""
    by_day: dict[str, list[float]] = defaultdict(list)
    for p in passes:
        if p["vrp_mw"] is not None:
            by_day[p["at"].strftime("%Y-%m-%d")].append(p["vrp_mw"])
    out = []
    energy, prev = 0.0, None
    d = start.replace(hour=0, minute=0, second=0, microsecond=0)
    while d < end:
        key = d.strftime("%Y-%m-%d")
        v = by_day.get(key, [])
        peak = max(v) if v else 0.0
        if prev is not None:
            energy += (prev + peak) / 2 * 1e6 * 86400
        prev = peak
        out.append(
            {
                "day": key,
                "overpasses": len(v),
                "vrp_max_mw": round(peak, 3) if v else None,
                "vrp_mean_mw": round(sum(v) / len(v), 3) if v else None,
                "energy_j": energy,
            }
        )
        d += timedelta(days=1)
    return out
