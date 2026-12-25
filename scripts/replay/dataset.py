"""The replay's dataset: 25 hours of the 2009 eruption of Redoubt Volcano, Alaska, and where to get it.

The window holds a strong shallow swarm and the first explosion after it. Waveforms and responses come from the
EarthScope archive (network AV, https://doi.org/10.7914/SN/AV), analyst picks, locations and magnitudes from the Alaska
Volcano Observatory's catalogue for 2009 (USGS Data Series 531, https://pubs.usgs.gov/ds/531/). Cite both when you
publish anything made with them. Everything is kept in .state/replay, which git ignores.
"""

from __future__ import annotations

import os
from pathlib import Path
from typing import Any

from obspy import UTCDateTime

ROOT = Path(__file__).resolve().parents[2]
DATA = Path(os.environ.get("REPLAY_DATA") or ROOT / ".state" / "replay")

FDSN = os.environ.get("REPLAY_FDSN", "https://service.iris.edu/fdsnws")
CATALOGUE_URL = "https://pubs.usgs.gov/ds/531/2009_AVO_Seismic_Catalog.zip"
CATALOGUE_DIR = "2009_AVO_Seismic_Catalog"
AGENCY = "AVO"

START = UTCDateTime(2009, 3, 22, 12)
END = UTCDateTime(2009, 3, 23, 13)
EXPLOSION = UTCDateTime(2009, 3, 23, 6, 38)  # the first; to the minute (avo.alaska.edu/eruption/redoubt-2009-3)
MARGIN = 1800.0  # seconds fetched on each side, for filters to settle and codas to end
BLOCK = 5 * 3600.0  # one file

NETWORK = "AV"
# The stations the analysts picked from. The four temporary broadbands (RD01, RD02, RD03, RDW) are left out: the
# analysts had no picks on them. BGR is left out too: its samples hardly change.
STATIONS = {
    "REF": "EHZ",
    "RDN": "EHZ",
    "RSO": "EHZ",
    "NCT": "EHZ",
    "DFR": "EHZ",
    "RED": "EHZ",
    "RDE": "EHZ",
    "RDT": "EHZ",
    "RDJH": "BHZ",
    "RDWB": "BHZ",
}
ML_STATIONS = ("REF", "RDN", "RSO", "RDWB")  # the four nearest the vent

SUMMIT = (60.485, -152.742, 3108.0)  # latitude, longitude, metres
RADIUS_KM = 15.0  # events farther from the summit, or deeper than MAX_DEPTH_KM, are not the volcano's
MAX_DEPTH_KM = 20.0


def volcano() -> dict[str, Any]:
    """The volcano's settings as GET /v1/volcanoes gives them. The layers are model 4 of the catalogue's
    hypoe/crustal.prm (tops there count down from 3 km above sea level), so locations differ by method, not model."""
    lat, lon, elevation = SUMMIT
    layers = [(-3.0, 2.9, 1.80), (-1.7, 5.1, 1.80), (1.5, 6.4, 1.72), (17.0, 7.0, 1.78)]
    return {
        "id": "replay",
        "location": {
            "summit": {"lat": lat, "lon": lon, "elevation_m": elevation},
            "radius_km": RADIUS_KM,
            "max_depth_km": MAX_DEPTH_KM,
            "model": {
                "name": "published",
                "layers": [{"top_km": t, "vp_km_s": vp, "vp_vs": r} for t, vp, r in layers],
            },
        },
        "stations": [f"{NETWORK}.{s}" for s in STATIONS],
        # The default merge_s (15) suits rockfalls and joins a swarm's events; everything else is the default.
        "detector": {"enabled": True, "channel": "EHZ,BHZ", "merge_s": 2.0},
        "magnitude": {"streams": [sid(s) for s in ML_STATIONS], "types": ["VT"]},
    }


def sid(station: str, channel: str = "") -> str:
    """The FDSN source identifier of a station's channel, by default its vertical."""
    return f"FDSN:{NETWORK}_{station}__{'_'.join(channel or STATIONS.get(station, 'EHZ'))}"


def blocks() -> list[tuple[UTCDateTime, UTCDateTime]]:
    """The time spans the waveform files cover, margins included."""
    out, t, end = [], START - MARGIN, END + MARGIN
    while t < end:
        out.append((t, min(t + BLOCK, end)))
        t += BLOCK
    return out


def waveform_file(station: str, start: UTCDateTime) -> Path:
    """The miniSEED file of one station and block."""
    return DATA / "waveforms" / station / f"{start.strftime('%Y%m%dT%H%M%S')}.mseed"
