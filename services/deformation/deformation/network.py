"""The geodetic network the service processes: GNSS stations, tiltmeters and EDM lines.

It is configuration (a JSON file): which registry sites carry the instruments, and what the registry does not know
(the reference station far from the volcano, reflectors, antenna and receiver names, tilt axis azimuths). Positions
of registry sites and the volcano come from the registry when it answers, the file's values otherwise.
"""

from __future__ import annotations

import json
import logging
import math
from dataclasses import dataclass, field, replace
from pathlib import Path
from typing import Any

from .geodesy import EN, LonLat, to_local

LOG = logging.getLogger("deformation.network")


@dataclass(frozen=True)
class Volcano:
    """The volcano the network surrounds: the origin of the local frame."""

    id: str
    lon: float
    lat: float
    elevation_m: float


@dataclass(frozen=True)
class GnssStation:
    """One GNSS station."""

    code: str
    role: str  # monitoring | reference
    lon: float
    lat: float
    height_m: float
    receiver: str = ""
    antenna: str = ""
    site_id: str = ""
    segments: str = ""  # the segment stream of its hourly RINEX
    source: str = ""  # pride | simulation; empty: the service's default


@dataclass(frozen=True)
class Tiltmeter:
    """A tiltmeter at a GNSS station, with its data API channels."""

    station: str
    azimuth_x_deg: float
    x: str = ""
    y: str = ""
    temperature: str = ""
    source: str = ""

    @property
    def live(self) -> dict[str, str] | None:
        """The raw channels, when the tiltmeter streams through the data API."""
        return {"x": self.x, "y": self.y} if self.x and self.y else None


@dataclass(frozen=True)
class EdmPoint:
    """A benchmark or reflector."""

    site_id: str
    name: str
    lon: float
    lat: float
    height_m: float


@dataclass(frozen=True)
class EdmLine:
    """A line from a benchmark to a reflector."""

    id: str
    title: str
    benchmark: EdmPoint
    reflector: EdmPoint
    interval_days: int = 14


@dataclass(frozen=True)
class Network:
    """Everything the service processes."""

    volcano: Volcano
    reference: str
    stations: list[GnssStation]
    tilt: list[Tiltmeter] = field(default_factory=list)
    edm: list[EdmLine] = field(default_factory=list)

    def station(self, code: str) -> GnssStation | None:
        """The station with this code."""
        return next((s for s in self.stations if s.code == code), None)

    def line(self, line_id: str) -> EdmLine | None:
        """The EDM line with this id."""
        return next((x for x in self.edm if x.id == line_id), None)

    @property
    def origin(self) -> LonLat:
        """The summit."""
        return LonLat(self.volcano.lon, self.volcano.lat)

    def local(self, lon: float, lat: float) -> EN:
        """Metres east and north of the summit."""
        return to_local(LonLat(lon, lat), self.origin)

    @property
    def codes(self) -> list[str]:
        """Station codes in network order."""
        return [s.code for s in self.stations]

    @property
    def monitoring(self) -> list[str]:
        """Codes of the monitoring stations."""
        return [s.code for s in self.stations if s.role == "monitoring"]


def _point(d: dict[str, Any]) -> EdmPoint:
    return EdmPoint(d.get("site_id", ""), d["name"], float(d["lon"]), float(d["lat"]), float(d.get("height_m", 0)))


def parse(doc: dict[str, Any]) -> Network:
    """A network from its JSON document."""
    v = doc["volcano"]
    stations = [
        GnssStation(
            code=s["code"],
            role=s.get("role", "monitoring"),
            lon=float(s["lon"]),
            lat=float(s["lat"]),
            height_m=float(s.get("height_m", 0)),
            receiver=s.get("receiver", ""),
            antenna=s.get("antenna", ""),
            site_id=s.get("site_id", ""),
            segments=s.get("segments", ""),
            source=s.get("source", ""),
        )
        for s in doc["stations"]
    ]
    codes = {s.code for s in stations}
    if len(codes) != len(stations):
        raise ValueError("station codes must be unique")
    reference = doc.get("reference") or next((s.code for s in stations if s.role == "reference"), stations[0].code)
    if reference not in codes:
        raise ValueError(f"the reference station {reference} is not in the network")
    tilt = [
        Tiltmeter(
            t["station"],
            float(t.get("azimuth_x_deg", 0)),
            t.get("x", ""),
            t.get("y", ""),
            t.get("temperature", ""),
            t.get("source", ""),
        )
        for t in doc.get("tilt", [])
    ]
    for t in tilt:
        if t.station not in codes:
            raise ValueError(f"tiltmeter at unknown station {t.station}")
    edm = [
        EdmLine(e["id"], e["title"], _point(e["benchmark"]), _point(e["reflector"]), int(e.get("interval_days", 14)))
        for e in doc.get("edm", [])
    ]
    return Network(
        Volcano(v["id"], float(v["lon"]), float(v["lat"]), float(v.get("elevation_m", 0))),
        reference,
        stations,
        tilt,
        edm,
    )


def load(path: Path, registry: dict[str, Any] | None = None, volcano: str | None = None) -> Network:
    """One volcano's network (default the first) from a settings export file, with the registry's positions."""
    scopes = json.loads(path.read_text())["scopes"]
    vid = volcano or min(scopes)
    net = network_of(vid, scopes[vid])
    usable, _ = complete(with_registry(net, registry) if registry is not None else net)
    if usable is None:
        raise ValueError(f"{path}: {vid} has no position for the volcano or its reference station")
    return usable


def network_of(scope: str, doc: dict[str, Any]) -> Network:
    """The network a document describes; positions the document leaves out are NaN until the registry fills them."""
    nan = math.nan
    s = doc.get("summit") or {}
    full = {
        **doc,
        "volcano": {
            "id": scope,
            "lon": s.get("lon", nan),
            "lat": s.get("lat", nan),
            "elevation_m": s.get("elevation_m", 0),
        },
        "stations": [{"lon": nan, "lat": nan, **st} for st in doc.get("stations") or []],
        "edm": [
            {
                **e,
                "benchmark": {"lon": nan, "lat": nan, **e.get("benchmark", {})},
                "reflector": {"lon": nan, "lat": nan, **e.get("reflector", {})},
            }
            for e in doc.get("edm") or []
        ],
    }
    return parse(full)


def with_registry(net: Network, doc: dict[str, Any]) -> Network:
    """The network with the registry's positions for the volcano and every site it names."""
    sites: dict[str, dict[str, Any]] = {}
    for s in doc.get("sites") or []:
        p = s.get("placement") or {}
        if p.get("kind") == "geo" and "lon" in p and "lat" in p:
            sites[s["id"]] = {"lon": float(p["lon"]), "lat": float(p["lat"]), "h": p.get("elevation_m")}
    volcano = net.volcano
    for v in doc.get("volcanoes") or []:
        p = v.get("placement") or {}
        if v.get("id") == volcano.id and p.get("kind") == "geo":
            volcano = Volcano(volcano.id, float(p["lon"]), float(p["lat"]), float(p.get("elevation_m") or 0))

    def moved(lon: float, lat: float, h: float, site: str) -> tuple[float, float, float]:
        s = sites.get(site)
        if not s:
            return lon, lat, h
        return s["lon"], s["lat"], float(s["h"]) if s["h"] is not None else h

    stations = []
    for st in net.stations:
        lon, lat, h = moved(st.lon, st.lat, st.height_m, st.site_id)
        stations.append(replace(st, lon=lon, lat=lat, height_m=h))
    edm = []
    for line in net.edm:
        pts = []
        for p in (line.benchmark, line.reflector):
            lon, lat, h = moved(p.lon, p.lat, p.height_m, p.site_id)
            pts.append(replace(p, lon=lon, lat=lat, height_m=h))
        edm.append(replace(line, benchmark=pts[0], reflector=pts[1]))
    return replace(net, volcano=volcano, stations=stations, edm=edm)


def complete(net: Network) -> tuple[Network | None, list[str]]:
    """The network without what still has no position (a site the registry does not know), and what was left out;
    None when the volcano or the reference station has no position."""
    if math.isnan(net.volcano.lon) or math.isnan(net.volcano.lat):
        return None, ["volcano"]
    placed = [s for s in net.stations if not (math.isnan(s.lon) or math.isnan(s.lat))]
    left = [s.code for s in net.stations if s not in placed]
    codes = {s.code for s in placed}
    edm = [e for e in net.edm if not any(math.isnan(p.lon) or math.isnan(p.lat) for p in (e.benchmark, e.reflector))]
    left += [e.id for e in net.edm if e not in edm]
    if net.reference not in codes:
        return None, left
    return replace(net, stations=placed, tilt=[t for t in net.tilt if t.station in codes], edm=edm), left
