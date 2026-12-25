"""Download the replay's waveforms, station metadata and catalogue. Files already there are kept, so an interrupted
download continues where it stopped.

    python scripts/replay/fetch.py
"""

from __future__ import annotations

import shutil
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import zipfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import dataset as ds
from obspy import UTCDateTime

TABLES = ("origin", "netmag", "assoc", "arrival")
WORKERS = 4  # the archive asks for few connections at a time
HEADERS = {"User-Agent": "seismic-replay/1.0"}  # some servers refuse Python's default name


def download(url: str, dest: Path, attempts: int = 4) -> bool:
    """Fetch url into dest; False when the service has no data for it."""
    if dest.exists():
        return True
    dest.parent.mkdir(parents=True, exist_ok=True)
    part = dest.with_name(dest.name + ".part")
    for i in range(attempts):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=HEADERS), timeout=120) as r:
                if r.status == 204:
                    return False
                with part.open("wb") as f:
                    shutil.copyfileobj(r, f)
            part.rename(dest)
            return True
        except urllib.error.HTTPError as e:
            if e.code == 404:
                return False
            if e.code < 500 and e.code != 429:
                raise
        except OSError:
            pass
        time.sleep(2 * 2**i)
    raise SystemExit(f"could not download {url}")


def query(service: str, station: str, start: UTCDateTime, end: UTCDateTime, **extra: str) -> str:
    """An FDSN query for one station's vertical channel."""
    params = {"net": ds.NETWORK, "sta": station, "loc": "--", "cha": ds.STATIONS[station], **extra}
    params |= {"start": start.strftime("%Y-%m-%dT%H:%M:%S"), "end": end.strftime("%Y-%m-%dT%H:%M:%S")}
    return f"{ds.FDSN}/{service}/1/query?{urllib.parse.urlencode(params)}"


def catalogue() -> None:
    """The catalogue's database tables, out of its archive (the pick files and plots are not needed)."""
    out = ds.DATA / "catalogue"
    if all((out / f"{t}.txt").exists() for t in TABLES):
        return
    archive = ds.DATA / "catalogue.zip"
    if not download(ds.CATALOGUE_URL, archive):
        raise SystemExit(f"the catalogue is no longer at {ds.CATALOGUE_URL}")
    out.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(archive) as z:
        for t in TABLES:
            (out / f"{t}.txt").write_bytes(z.read(f"{ds.CATALOGUE_DIR}/db2009.{t}"))


def main() -> int:
    """Download everything; the exit status is 1 when a station has no metadata."""
    catalogue()
    jobs = [(s, a, b) for s in ds.STATIONS for a, b in ds.blocks()]
    missing: list[str] = []
    with ThreadPoolExecutor(WORKERS) as pool:
        meta = pool.map(
            lambda s: download(
                query("station", s, ds.START - ds.MARGIN, ds.END + ds.MARGIN, level="response"),
                ds.DATA / "stations" / f"{s}.xml",
            ),
            ds.STATIONS,
        )
        without = [s for s, ok in zip(ds.STATIONS, meta, strict=True) if not ok]
        data = pool.map(lambda j: download(query("dataselect", *j), ds.waveform_file(j[0], j[1])), jobs)
        for (s, a, _), ok in zip(jobs, data, strict=True):
            if not ok:
                missing.append(f"{s} from {a}")
    size = sum(p.stat().st_size for p in ds.DATA.rglob("*") if p.is_file())
    print(f"{len(jobs) - len(missing)} of {len(jobs)} waveform files, {size / 1e6:.0f} MB in {ds.DATA}")
    for m in missing:
        print("no waveforms:", m)
    for s in without:
        print("no station metadata:", s)
    return 1 if without else 0


if __name__ == "__main__":
    sys.exit(main())
