"""Synthetic but physically consistent observations, for a platform without real GNSS data (the local demo).

A Mogi source below the summit deflated slowly, rested and has been inflating since 140 days before the anchor day
(the first day the service ran); plate motion with common-mode noise in the global frame; seasonal terms, white
noise, outliers, data gaps, a regional earthquake and an antenna change; tiltmeters affected by temperature; EDM
campaigns. Every value is a deterministic function of the station, the day and the anchor, so a day solved twice
gives the same numbers. Everything it produces is flagged as simulated.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
from typing import Any

from .fit import YEAR
from .geodesy import EN
from .mogi import mogi, mogi_tilt
from .network import EdmLine, GnssStation, Network

ENGINE = "simulation"
SOURCE = (250.0, -300.0, 2600.0)  # east, north of the summit and depth, m
HISTORY_DAYS = 1100
EPISODE = {
    "deflation_start": -1000,
    "deflation_end": -700,
    "inflation_start": -140,
    "earthquake": -310,
    "antenna": -200,
}
ANTENNA_STATION = "ST03"
PLATE = {"e": 22.0, "n": -9.0, "u": 0.0}
QUAKE_STEP = {"e": -3.1, "n": 1.4, "u": -0.5}
ANTENNA_STEP = {"e": 3.8, "n": -2.1, "u": 12.5}
TILT_TEMPERATURE = {"ST01": 0.32, "ST03": 0.18}
_M = 0xFFFFFFFF


def hash01(*parts: object) -> float:
    """A uniform number in [0, 1) from the parts (FNV-1a with a final mix)."""
    h = 2166136261
    for ch in "|".join(str(p) for p in parts):
        h = ((h ^ ord(ch)) * 16777619) & _M
    h ^= h >> 13
    h = (h * 0x5BD1E995) & _M
    h ^= h >> 15
    return h / 4294967296


def gauss(*parts: object) -> float:
    """A standard normal number from the parts."""
    u = max(1e-12, hash01(*parts, "a"))
    v = hash01(*parts, "b")
    return math.sqrt(-2 * math.log(u)) * math.cos(2 * math.pi * v)


def noon(day: date) -> float:
    """Seconds since 1970 at 12:00 UTC of the day."""
    return datetime(day.year, day.month, day.day, 12, tzinfo=timezone.utc).timestamp()


def volume_at(d: int) -> float:
    """Cumulative volume change of the source, m³, d days from the anchor."""
    a, b, c = EPISODE["deflation_start"], EPISODE["deflation_end"], EPISODE["inflation_start"]
    v = 0.0
    if d > a:
        v -= 0.5e6 * (min(d, b) - a) / 365.25
    if d > c:
        x = d - c
        v += 2.2e6 * x * (1 + 0.25 * x / 140) / 365.25
    return v


@dataclass
class SimSolution:
    """One simulated daily solution, in mm in the global frame relative to the station's reference coordinates."""

    e: float
    n: float
    u: float
    se: float
    sn: float
    su: float
    fix_rate: float
    rms_mm: float
    satellites: int
    epochs: int


class Simulation:
    """The synthetic network, anchored at a day."""

    def __init__(self, net: Network, anchor: date) -> None:
        self.net = net
        self.anchor = anchor
        self.start = anchor - timedelta(days=HISTORY_DAYS)

    def d(self, day: date) -> int:
        """Days from the anchor (negative before it)."""
        return (day - self.anchor).days

    def _at(self, lon: float, lat: float) -> EN:
        return self.net.local(lon, lat)

    def _missing(self, code: str, d: int, day_number: int) -> bool:
        if code == "ST06" and d >= -4:
            return True
        if code == "ST04" and -75 <= d <= -63:
            return True
        if code == "ST05" and -400 <= d <= -381:
            return True
        return hash01(code, day_number, "gap") < 0.02

    def gnss(self, st: GnssStation, day: date, tier: str) -> SimSolution | None:
        """The day's solution with rapid or final products, or None on a day without data."""
        d = self.d(day)
        if day < self.start:
            return None
        t = noon(day)
        dn = int(t // 86400)
        if self._missing(st.code, d, dn):
            return None
        yr = (t - noon(self.start)) / YEAR
        w = 2 * math.pi * t / YEAR
        phase = hash01(st.code, "phase") * 2 * math.pi
        at = self._at(st.lon, st.lat)
        if st.role == "monitoring":
            ue, un, uu = mogi(SOURCE[0], SOURCE[1], SOURCE[2], volume_at(d), at.e, at.n)
            m = {"e": float(ue) * 1000, "n": float(un) * 1000, "u": float(uu) * 1000}
        else:
            m = {"e": 0.0, "n": 0.0, "u": 0.0}
        q = 1 + 0.5 * hash01(st.code, dn, "q")
        rapid = tier == "rapid"
        widen = 1.25 if rapid else 1.0
        sig = {"e": 1.3 * q * widen, "n": 1.2 * q * widen, "u": 4.0 * q * widen}
        seasonal = {"e": 1.6, "n": 1.2, "u": 4.5}
        out: dict[str, float] = {}
        for k in ("e", "n", "u"):
            v = PLATE[k] * yr + m[k]
            v += seasonal[k] * math.sin(w + phase + (1 if k == "u" else 0))
            v += gauss("cm", dn, k) * (2.5 if k == "u" else 1.0)
            v += gauss(st.code, dn, k) * sig[k] / widen * 0.9
            if rapid:
                v += gauss(st.code, dn, k, "rapid") * sig[k] * 0.5
            if d >= EPISODE["earthquake"]:
                v += QUAKE_STEP[k]
            if st.code == ANTENNA_STATION and d >= EPISODE["antenna"]:
                v += ANTENNA_STEP[k]
            if hash01(st.code, dn, "out") < 0.007:
                v += (25 if k == "u" else 9) * (-1 if hash01(st.code, dn, "sign", k) < 0.5 else 1)
            out[k] = v

        def h(key: str) -> float:
            return hash01(st.code, dn, key)

        return SimSolution(
            out["e"],
            out["n"],
            out["u"],
            sig["e"],
            sig["n"],
            sig["u"],
            fix_rate=round(min(0.99, 0.86 + 0.13 * h("f") - (0.04 if rapid else 0)), 3),
            rms_mm=round(5 + 4 * h("r") + (0.8 if rapid else 0), 2),
            satellites=18 + int(h("s") * 12),
            epochs=2880 - int(h("e") ** 4 * 400),
        )

    def tilt(self, station: str, day: date) -> tuple[float, float, float] | None:
        """The day's raw mean tilt in the instrument's X and Y axes (µrad) and the sensor temperature (°C)."""
        cfg = next((t for t in self.net.tilt if t.station == station), None)
        st = self.net.station(station)
        if cfg is None or st is None or day < self.start:
            return None
        d = self.d(day)
        t = noon(day)
        dn = int(t // 86400)
        if hash01(station, dn, "tgap") < 0.015 or (station == "ST03" and -230 <= d <= -214):
            return None
        at = self._at(st.lon, st.lat)
        radial_az = math.atan2(at.e - SOURCE[0], at.n - SOURCE[1])
        rel = radial_az - math.radians(cfg.azimuth_x_deg)
        base = mogi_tilt(*SOURCE, volume_at(-HISTORY_DAYS), at.e, at.n) * 1e6
        tilt = mogi_tilt(*SOURCE, volume_at(d), at.e, at.n) * 1e6 - base
        w = 2 * math.pi * t / YEAR
        temp = 14 + 2.4 * math.sin(w + 0.6) + gauss(station, dn, "temp") * 0.8
        k = TILT_TEMPERATURE.get(station, 0.2)
        phi = hash01(station, "tphi") * 2 * math.pi
        x = 3.1 + tilt * math.cos(rel) + k * math.cos(phi) * (temp - 14) + gauss(station, dn, "x") * 0.12
        y = -1.7 + tilt * math.sin(rel) + k * math.sin(phi) * (temp - 14) + gauss(station, dn, "y") * 0.12
        return x, y, temp

    def edm(self, line: EdmLine, until: date) -> list[dict[str, Any]]:
        """The line's campaign measurements from the start of the history up to the day."""
        b = self._at(line.benchmark.lon, line.benchmark.lat)
        r = self._at(line.reflector.lon, line.reflector.lat)
        out: list[dict[str, Any]] = []
        last = self.d(until)
        for d in range(-HISTORY_DAYS + 5, last, line.interval_days):
            jitter = round((hash01(line.id, d, "j") - 0.5) * 6)
            k = min(last - 1, d + jitter)
            day = self.anchor + timedelta(days=k)
            t = noon(day) - 4 * 3600 + round(hash01(line.id, d, "h") * 3) * 3600
            dn = int(t // 86400)
            if hash01(line.id, dn, "rain") < 0.1:
                continue
            dv = volume_at(k)
            mb = mogi(SOURCE[0], SOURCE[1], SOURCE[2], dv, b.e, b.n)
            mr = mogi(SOURCE[0], SOURCE[1], SOURCE[2], dv, r.e, r.n)
            de = r.e + float(mr[0]) - (b.e + float(mb[0]))
            dn_ = r.n + float(mr[1]) - (b.n + float(mb[1]))
            du = line.reflector.height_m + float(mr[2]) - (line.benchmark.height_m + float(mb[2]))
            dist = math.sqrt(de * de + dn_ * dn_ + du * du)
            sigma = 1.5 + dist * 0.5e-3
            when = datetime.fromtimestamp(t, timezone.utc)
            out.append(
                {
                    "id": f"sim-{line.id}-{dn}",
                    "measured_at": when,
                    "distance_m": round(dist + gauss(line.id, dn, "n") * sigma / 1000, 4),
                    "sigma_mm": round(sigma, 1),
                    "temperature_c": round(18 + gauss(line.id, dn, "tc") * 3, 1),
                    "pressure_hpa": round(870 + gauss(line.id, dn, "p") * 4, 1),
                    "campaign": when.strftime("%Y-%m"),
                }
            )
        return out

    def events(self) -> list[dict[str, Any]]:
        """The annotations of the synthetic history (they explain its offsets and episodes)."""

        def at(days: int, hours: int) -> datetime:
            a = self.anchor + timedelta(days=days)
            return datetime(a.year, a.month, a.day, tzinfo=timezone.utc) + timedelta(hours=hours)

        rows: list[tuple[str, str, int, int, list[str], str, str, bool, str]] = [
            (
                "ev-antenna-st03",
                "antenna_change",
                EPISODE["antenna"],
                2,
                [ANTENNA_STATION],
                "Antenna replaced after lightning damage",
                "New choke ring CR-3 mounted on the same monument; height measured to the reference point.",
                True,
                "analyst@kaldera.local",
            ),
            (
                "ev-quake-regional",
                "earthquake",
                EPISODE["earthquake"],
                9,
                [],
                "Regional earthquake M 6.1, 140 km south",
                "Small coseismic offset at every station, including the reference.",
                True,
                "analyst@kaldera.local",
            ),
            (
                "ev-onset",
                "eruption",
                EPISODE["inflation_start"],
                0,
                [],
                "Onset of summit inflation",
                "Radial outward motion and uplift began at the summit stations; seismicity rose two weeks later.",
                False,
                "analyst@kaldera.local",
            ),
            (
                "ev-st04-power",
                "data_gap",
                -75,
                6,
                ["ST04"],
                "Solar charge controller failure",
                "No data until the controller was replaced.",
                False,
                "operator@kaldera.local",
            ),
            (
                "ev-st04-fix",
                "maintenance",
                -63,
                3,
                ["ST04"],
                "Charge controller replaced",
                "",
                False,
                "operator@kaldera.local",
            ),
            (
                "ev-st01-firmware",
                "receiver_change",
                -45,
                4,
                ["ST01"],
                "Receiver firmware 5.2 installed",
                "No antenna or height change; no offset expected.",
                False,
                "operator@kaldera.local",
            ),
            (
                "ev-st06-outage",
                "data_gap",
                -4,
                1,
                ["ST06"],
                "ST06 stopped sending",
                "Radio link down; a visit is planned.",
                False,
                "operator@kaldera.local",
            ),
        ]
        known = set(self.net.codes)
        return [
            {
                "id": i,
                "kind": k,
                "at": at(dd, hh),
                "stations": [s for s in sts if s in known],
                "title": title,
                "notes": notes,
                "step": step,
                "created_by": who,
            }
            for i, k, dd, hh, sts, title, notes, step, who in rows
            if all(s in known for s in sts)
        ]
