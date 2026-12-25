"""Satellite products for PRIDE PPP-AR, the ones PRIDE's own pdp3 chooses, from a mirror.

Rapid: Wuhan University's WUM0MGXRAP (a day or two after the day), from ftp://igs.gnsswhu.cn/pub/whu/phasebias.
Final: the Wuhan combination centre's WCC0OPSFIN (about two weeks after), from ftps://bdspride.com/wcc. Both are
multi-GNSS orbits, integer-recovery clocks, observable-specific code and phase biases, Earth rotation parameters and
satellite attitude in IGS20; with them come the day's merged broadcast navigation and PRIDE's current leap-second
and satellite tables. (WUM0MGXFIN, the analysis centre's MGEX final, carries pseudo-absolute phase biases that do not
fix with PRIDE: tested on a real day, 34 % fixed and 45 mm phase RMS against 97 % and 13.5 mm with the rapid set.)

A mirror keeps the archives' relative paths under one root, so a file:// directory on a volume, an http(s) copy or
the archives themselves (rapid_url and final_url apart) serve as base URLs.
"""

from __future__ import annotations

import gzip
import shutil
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import date
from pathlib import Path
from typing import Literal

__all__ = ["KINDS", "PREFIX", "TABLES", "ProductMirror", "ProductSet", "Tier", "gps_week", "mirror_layout"]

Tier = Literal["rapid", "final"]

GPS_EPOCH = date(1980, 1, 6)

PREFIX: dict[str, str] = {"rapid": "WUM0MGXRAP", "final": "WCC0OPSFIN"}

# Product kind -> the long-name suffix after <prefix>_<yyyy><ddd>0000_.
KINDS: dict[str, str] = {
    "orbits": "01D_05M_ORB.SP3",
    "clocks": "01D_30S_CLK.CLK",
    "biases": "01D_01D_OSB.BIA",
    "erp": "01D_01D_ERP.ERP",
    "attitude": "01D_30S_ATT.OBX",
}
_RAPID_DIR = {"orbits": "orbit", "clocks": "clock", "biases": "bias", "erp": "orbit", "attitude": "orbit"}


def gps_week(day: date) -> int:
    """GPS week of a day."""
    return (day - GPS_EPOCH).days // 7


def _ydoy(day: date) -> tuple[int, int]:
    return day.year, day.timetuple().tm_yday


def product_name(day: date, tier: Tier, kind: str) -> str:
    """Long file name of one product, without the .gz the archive adds."""
    y, d = _ydoy(day)
    return f"{PREFIX[tier]}_{y}{d:03d}0000_{KINDS[kind]}"


def nav_name(day: date) -> str:
    """The IGS merged broadcast navigation file of the day."""
    y, d = _ydoy(day)
    return f"BRDC00IGS_R_{y}{d:03d}0000_01D_MN.rnx"


# PRIDE's own tables that change with time: leap seconds and the satellite list (PRNs, blocks, maneuvers). The
# installed copies age; pdp3 refreshes them online, so a mirror holds the current ones.
TABLES = {"leap.sec": "whu/phasebias/table/leap.sec", "sat_parameters": "whu/phasebias/table/sat_parameters"}


def mirror_layout(day: date) -> dict[str, dict[str, str]]:
    """Per tier, product kind -> relative path (under the mirror's base URL) a mirror holds for one day.

    Products and navigation are gzip-compressed; leap.sec and sat_parameters are the current tables, shared by
    every day.
    """
    y, d = _ydoy(day)
    common = {"nav": f"gps/data/daily/{y}/{d:03d}/{y % 100:02d}p/{nav_name(day)}.gz", **TABLES}
    rapid = {k: f"whu/phasebias/{y}/{_RAPID_DIR[k]}/{product_name(day, 'rapid', k)}.gz" for k in KINDS}
    final = {k: f"wcc/{gps_week(day)}/{product_name(day, 'final', k)}.gz" for k in KINDS}
    return {"rapid": {**rapid, **common}, "final": {**final, **common}}


@dataclass(frozen=True)
class ProductSet:
    """The products one day is solved with. orbits, clocks and biases are the labels the API reports."""

    day: date
    tier: Tier
    source: str
    orbits: str
    clocks: str
    biases: str
    files: dict[str, Path] = field(default_factory=dict)


def _url_fetch(url: str) -> bytes:
    with urllib.request.urlopen(url, timeout=300) as r:
        data: bytes = r.read()
        return data


def _where(url: str) -> str:
    u = urllib.parse.urlsplit(url)
    return "local mirror" if u.scheme == "file" else (u.hostname or "mirror")


class ProductMirror:
    """Fetches a day's products into cache_dir (decompressed) and reports which tier exists.

    base_url serves every path of mirror_layout; final_url, when given, serves the final products' paths instead
    (the archives keep rapid and final products on different hosts). fetch(url) returns the bytes or raises
    (urllib.error.URLError, OSError, ValueError) when absent; the default reads file, http(s) and ftp URLs.
    """

    def __init__(
        self,
        base_url: str,
        cache_dir: Path,
        fetch: Callable[[str], bytes] | None = None,
        final_url: str | None = None,
    ) -> None:
        self.base_url = base_url.rstrip("/")
        self.final_url = (final_url or base_url).rstrip("/")
        self.cache_dir = cache_dir
        self.fetch = fetch or _url_fetch

    def _get(self, base: str, rel: str, dest: Path) -> Path | None:
        if dest.exists() and dest.stat().st_size > 0:
            return dest
        try:
            raw = self.fetch(f"{base}/{rel}")
        except (urllib.error.URLError, OSError, ValueError):
            return None
        if raw[:2] == b"\x1f\x8b":
            try:
                raw = gzip.decompress(raw)
            except (OSError, EOFError):
                return None
        if not raw:
            return None
        dest.parent.mkdir(parents=True, exist_ok=True)
        tmp = dest.with_suffix(dest.suffix + ".part")
        tmp.write_bytes(raw)
        shutil.move(tmp, dest)
        return dest

    def get(self, day: date, tier: Tier) -> ProductSet | None:
        """The tier's products for the day, or None while any of them is not on the mirror."""
        files: dict[str, Path] = {}
        y, d = _ydoy(day)
        for kind, rel in mirror_layout(day)[tier].items():
            name = rel.rsplit("/", 1)[-1].removesuffix(".gz")
            # Tables change over time: the copy fetched for a day stays with that day.
            dest = self.cache_dir / f"tables-{y}{d:03d}" / name if kind in TABLES else self.cache_dir / name
            base = self.final_url if tier == "final" and kind in KINDS else self.base_url
            got = self._get(base, rel, dest)
            if got is None and kind in TABLES:
                continue  # the installed table stands in
            if got is None:
                return None
            files[kind] = got
        label = "final" if tier == "final" else "rapid"
        centre = "Wuhan combination centre (WCC)" if tier == "final" else "Wuhan University (WUM)"
        where = _where(self.final_url if tier == "final" else self.base_url)
        return ProductSet(
            day=day,
            tier=tier,
            source=f"{centre}, {where}",
            orbits=label,
            clocks=label,
            biases=f"{label} (OSB)",
            files=files,
        )

    def best(self, day: date) -> ProductSet | None:
        """Final products when the mirror has them, otherwise rapid, otherwise None."""
        return self.get(day, "final") or self.get(day, "rapid")
