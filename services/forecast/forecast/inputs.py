"""The accelerating series a failure forecast is fitted to, read from the platform as the service's principal:
hourly event counts (events), RSAM and reduced displacement per station (derived streams on fdsnws), and radial
tilt (deformation), whose daily rate stands for the strain rate."""

from __future__ import annotations

import itertools
import json
import urllib.parse
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from typing import Any

KINDS = {
    "event_rate": {"unit": "events/h", "counts": True, "station": "none"},
    "rsam": {"unit": "counts", "counts": False, "station": "required"},
    "dr": {"unit": "cm²", "counts": False, "station": "required"},
    "tilt_rate": {"unit": "µrad/day", "counts": False, "station": "optional"},
}
DERIVED = {"rsam": ("RS", "UXZ", 1.0), "dr": ("DR", "UXS", 0.01)}  # DR (surface waves) is stored in 0.01 cm²
SPAN = timedelta(days=30)


@dataclass
class Series:
    """Samples in time order; a count series holds the events per bin_s bin starting at t."""

    t: list[datetime] = field(default_factory=list)
    v: list[float] = field(default_factory=list)
    unit: str = ""
    bin_s: int = 0


def ts(s: str) -> datetime:
    """An RFC 3339 time as an aware datetime."""
    d = datetime.fromisoformat(s.replace("Z", "+00:00"))
    return d if d.tzinfo else d.replace(tzinfo=timezone.utc)


def rfc(t: datetime) -> str:
    """RFC 3339 in UTC."""
    return t.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


Get = Callable[[str], Any]


class PlatformInputs:
    """Reads the series over HTTP; get(url) returns the parsed JSON body or raises."""

    def __init__(self, get: Get, events_url: str, fdsn_url: str, deformation_url: str) -> None:
        self.get = get
        self.events_url = events_url.rstrip("/")
        self.fdsn_url = fdsn_url.rstrip("/")
        self.deformation_url = deformation_url.rstrip("/")

    def fetch(self, volcano: str, inp: dict[str, Any], start: datetime, end: datetime) -> Series:
        """One input over [start, end)."""
        kind = inp.get("kind")
        if kind == "event_rate":
            q: list[tuple[str, str]] = [("volcano", volcano), ("start", rfc(start)), ("end", rfc(end)), ("bin", "hour")]
            q += [("type", t) for t in inp.get("types") or []]
            r = self.get(f"{self.events_url}/v1/seismicity?{urllib.parse.urlencode(q)}")
            types = inp.get("types") or []
            counts = r.get("counts") or {}
            total = (r.get("total") or {}).get("counts") or []
            out = Series(unit="events/h", bin_s=3600)
            for i, b in enumerate(r.get("bins") or []):
                v = sum(float((counts.get(t) or [0] * (i + 1))[i]) for t in types) if types else float(total[i])
                out.t.append(ts(b))
                out.v.append(v)
            return out
        if kind in DERIVED:
            st = str(inp.get("station") or "")
            net, _, sta = st.partition(".")
            loc, cha, scale = DERIVED[kind]
            sid = f"FDSN:{net}_{sta}_{loc}_{cha[0]}_{cha[1]}_{cha[2]}"
            out = Series(unit=KINDS[kind]["unit"])  # type: ignore[arg-type]
            f = start
            while f < end:
                t = min(f + SPAN, end)
                pts = max(10, min(20000, int((t - f).total_seconds() / 600)))
                q2 = urllib.parse.urlencode({"sid": sid, "start": rfc(f), "end": rfc(t), "max_points": pts})
                r = self.get(f"{self.fdsn_url}/v1/series?{q2}") or {}
                for p in r.get("points") or []:
                    v = p.get("v")
                    if v is None and p.get("min") is not None and p.get("max") is not None:
                        v = (p["min"] + p["max"]) / 2
                    if v is not None:
                        out.t.append(ts(p["t"]))
                        out.v.append(float(v) * scale)
                f = t
            return out
        if kind == "tilt_rate":
            st = str(inp.get("station") or "")
            if not st:
                q0 = urllib.parse.urlencode({"volcano": volcano})
                lst = self.get(f"{self.deformation_url}/v1/tilt/stations?{q0}").get("stations") or []
                if not lst:
                    raise LookupError("no tiltmeter")
                st = sorted(x["station"] for x in lst)[0]
            q3 = urllib.parse.urlencode({"volcano": volcano, "station": st, "from": rfc(start), "to": rfc(end)})
            r = self.get(f"{self.deformation_url}/v1/tilt/series?{q3}")
            samples: list[tuple[datetime, float]] = [
                (ts(t), float(v))
                for t, v in zip(r.get("t") or [], r.get("radial") or [], strict=False)
                if v is not None
            ]
            out = Series(unit="µrad/day")
            for (t0, v0), (t1, v1) in itertools.pairwise(samples):
                days = (t1 - t0).total_seconds() / 86400
                if days > 0:
                    out.t.append(t0 + (t1 - t0) / 2)
                    out.v.append((v1 - v0) / days)
            return out
        raise ValueError(f"unknown input {kind}")


def http_get(token: Callable[[], str], timeout: float = 30.0) -> Get:
    """A JSON GET with the service's bearer token; 204 is an empty object."""
    import urllib.error
    import urllib.request

    def get(url: str) -> Any:  # noqa: ANN401
        req = urllib.request.Request(url, headers={"Authorization": f"Bearer {token()}", "Accept": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                if resp.status == 204:
                    return {}
                return json.loads(resp.read())
        except urllib.error.HTTPError as e:
            msg = e.read().decode("utf-8", "replace")[:200]
            raise OSError(f"{e.code} {msg}") from None

    return get
