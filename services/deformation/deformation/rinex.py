"""RINEX 3 observation files: a station's hourly segment files joined into the 24-hour file PRIDE PPP-AR solves."""

from __future__ import annotations

import gzip
import shutil
import subprocess
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
from typing import Any

__all__ = ["RinexError", "count_epochs", "decode", "header_info", "join_daily"]

LABEL = slice(60, 80)


class RinexError(Exception):
    """A file that cannot be read as RINEX 3 observations."""


@dataclass
class _Parsed:
    header: list[str]
    epochs: list[tuple[datetime, list[str]]]


def decode(raw: bytes) -> str:
    """The text of a plain, gzip or Hatanaka-compressed (CRINEX) observation file."""
    if raw[:2] == b"\x1f\x8b":
        raw = gzip.decompress(raw)
    if raw[:80].find(b"CRINEX VERS") >= 0:
        raw = _crx2rnx(raw)
    return raw.decode("latin-1")


def _crx2rnx(raw: bytes) -> bytes:
    try:
        import hatanaka  # type: ignore[import-not-found,unused-ignore]

        out: bytes = hatanaka.crx2rnx(raw)
        return out
    except ImportError:
        pass
    exe = shutil.which("crx2rnx") or shutil.which("CRX2RNX")
    if exe is None:
        raise RinexError("Hatanaka-compressed file and neither the hatanaka package nor crx2rnx is installed")
    proc = subprocess.run([exe, "-"], input=raw, capture_output=True, timeout=120, check=False)
    if proc.returncode != 0:
        raise RinexError(f"crx2rnx failed: {proc.stderr.decode(errors='replace')[-300:]}")
    return proc.stdout


def _epoch_time(line: str) -> tuple[datetime, int, int] | None:
    """Time, event flag and record count of an epoch line ("> 2026 10 14 00 00  0.0000000  0 31"), or None."""
    if not line.startswith(">") or len(line) < 35:
        return None
    try:
        y, mo, d, h, mi = (int(line[i : i + n]) for i, n in ((2, 4), (7, 2), (10, 2), (13, 2), (16, 2)))
        sec = float(line[19:29])
        flag = int(line[31:32] or "0")
        n = int(line[32:35])
    except ValueError:
        return None
    whole = int(sec)
    micro = round((sec - whole) * 1e6)
    try:
        t = datetime(y, mo, d, h, mi, tzinfo=timezone.utc) + timedelta(seconds=whole, microseconds=micro)
    except ValueError:
        return None
    return t, flag, n


def _parse(text: str) -> _Parsed:
    lines = text.splitlines()
    end = next((i for i, ln in enumerate(lines) if ln[LABEL].strip() == "END OF HEADER"), None)
    if end is None:
        raise RinexError("no END OF HEADER")
    header = lines[: end + 1]
    version = next((ln for ln in header if ln[LABEL].strip() == "RINEX VERSION / TYPE"), "")
    if not version[:9].strip().startswith("3"):
        raise RinexError("not RINEX 3")
    epochs: list[tuple[datetime, list[str]]] = []
    i = end + 1
    while i < len(lines):
        head = _epoch_time(lines[i])
        if head is None:
            i += 1
            continue
        t, flag, n = head
        body = lines[i + 1 : i + 1 + n]
        if flag in (0, 1) and len(body) == n and all(not b.startswith(">") for b in body):
            epochs.append((t, [lines[i], *body]))
        i += 1 + n
    return _Parsed(header, epochs)


def _obs_types(header: list[str]) -> list[str]:
    return [ln[:60] for ln in header if ln[LABEL].strip() == "SYS / # / OBS TYPES"]


def _time_line(t: datetime, label: str, system: str) -> str:
    sec = t.second + t.microsecond / 1e6
    fields = f"{t.year:6d}{t.month:6d}{t.day:6d}{t.hour:6d}{t.minute:6d}{sec:13.7f}     {system:3s}"
    return fields.ljust(60) + label


def join_daily(hourly: list[tuple[datetime, bytes]], day: date) -> bytes | None:
    """One 24-hour RINEX 3 observation file for the UTC day from hourly files (plain, gzip or Hatanaka).

    The first readable file gives the header; later files whose observation types differ are left out, epochs
    outside the day and repeated epochs are dropped. None when no observation epoch remains.
    """
    lo = datetime(day.year, day.month, day.day, tzinfo=timezone.utc)
    hi = lo + timedelta(days=1)
    header: list[str] | None = None
    types: list[str] = []
    seen: dict[datetime, list[str]] = {}
    for _, raw in sorted(hourly, key=lambda f: f[0]):
        try:
            p = _parse(decode(raw))
        except (RinexError, OSError, EOFError, ValueError):
            continue
        if not p.epochs:
            continue
        if header is None:
            header, types = p.header, _obs_types(p.header)
        elif _obs_types(p.header) != types:
            continue
        for t, block in p.epochs:
            if lo <= t < hi and t not in seen:
                seen[t] = block
    if header is None or not seen:
        return None
    times = sorted(seen)
    first = next((ln for ln in header if ln[LABEL].strip() == "TIME OF FIRST OBS"), "")
    system = first[48:51].strip() or "GPS"
    out = [ln for ln in header if ln[LABEL].strip() not in ("TIME OF FIRST OBS", "TIME OF LAST OBS", "END OF HEADER")]
    out.append(_time_line(times[0], "TIME OF FIRST OBS", system))
    out.append(_time_line(times[-1], "TIME OF LAST OBS", system))
    out.append(" " * 60 + "END OF HEADER")
    for t in times:
        out.extend(seen[t])
    return ("\n".join(out) + "\n").encode("latin-1")


def count_epochs(obs: bytes) -> int:
    """Observation epochs (event flag 0 or 1) in a RINEX 3 observation file."""
    try:
        return len(_parse(decode(obs)).epochs)
    except (RinexError, OSError, EOFError, ValueError):
        return 0


def header_info(obs: bytes) -> dict[str, Any]:
    """Marker, receiver, antenna, approximate position (m, ECEF) and interval (s) from the header."""
    out: dict[str, Any] = {"marker": "", "receiver": "", "antenna": "", "approx_xyz": None, "interval_s": None}
    text = decode(obs)
    for ln in text.splitlines():
        label = ln[LABEL].strip()
        if label == "END OF HEADER":
            break
        if label == "MARKER NAME":
            out["marker"] = ln[:60].strip()
        elif label == "REC # / TYPE / VERS":
            out["receiver"] = ln[20:40].strip()
        elif label == "ANT # / TYPE":
            out["antenna"] = ln[20:40].strip()
        elif label == "APPROX POSITION XYZ":
            try:
                xyz = tuple(float(ln[i : i + 14]) for i in (0, 14, 28))
            except ValueError:
                continue
            out["approx_xyz"] = xyz if any(xyz) else None
        elif label == "INTERVAL":
            try:
                out["interval_s"] = float(ln[:10])
            except ValueError:
                continue
    return out
