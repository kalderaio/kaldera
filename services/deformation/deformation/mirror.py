"""Keeps a local product mirror: the archives' files for recent days, under their archive paths, so the service and
PRIDE PPP-AR run without the internet. Files already present are kept (products never change once published), except
the tables, which are refreshed every run."""

from __future__ import annotations

import logging
import urllib.error
from collections.abc import Callable
from datetime import date, timedelta
from pathlib import Path

from .products import KINDS, TABLES, mirror_layout

LOG = logging.getLogger("deformation.mirror")
RAPID_URL = "ftp://igs.gnsswhu.cn/pub"
FINAL_URL = "ftps://bdspride.com"
ANTEX_URL = "https://files.igs.org/pub/station/general"
ANTEX_FILES = ("igs20.atx",)


def _fetch(url: str) -> bytes:
    from .products import _url_fetch

    return _url_fetch(url)


def sync(
    root: Path,
    today: date,
    days: int,
    rapid_url: str = RAPID_URL,
    final_url: str = FINAL_URL,
    antex_url: str = ANTEX_URL,
    fetch: Callable[[str], bytes] = _fetch,
) -> dict[str, int]:
    """Fetch what is missing for the last `days` days (both tiers), the tables and the ANTEX files."""
    out = {"fetched": 0, "present": 0, "missing": 0}

    def get(url: str, dest: Path, refresh: bool = False) -> None:
        if dest.exists() and dest.stat().st_size > 0 and not refresh:
            out["present"] += 1
            return
        try:
            data = fetch(url)
        except (urllib.error.URLError, OSError, ValueError) as e:
            out["missing"] += 1
            LOG.info("not on the archive (yet)", extra={"url": url, "error": str(e)})
            return
        dest.parent.mkdir(parents=True, exist_ok=True)
        tmp = dest.with_suffix(dest.suffix + ".part")
        tmp.write_bytes(data)
        tmp.replace(dest)
        out["fetched"] += 1

    for rel in TABLES.values():
        get(f"{rapid_url}/{rel}", root / rel, refresh=True)
    for name in ANTEX_FILES:
        get(f"{antex_url}/{name}", root / "antex" / name, refresh=True)
    for k in range(1, days + 1):
        day = today - timedelta(days=k)
        for tier, paths in mirror_layout(day).items():
            if tier == "final" and k < 10:
                continue  # not published yet
            for kind, rel in paths.items():
                if kind in TABLES:
                    continue
                base = final_url if tier == "final" and kind in KINDS else rapid_url
                get(f"{base}/{rel}", root / rel)
    LOG.info("mirror synced", extra=out)
    return out
