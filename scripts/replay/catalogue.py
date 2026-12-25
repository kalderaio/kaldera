"""The published catalogue: read from its CSS 3.0 tables, and written as QuakeML 1.2 for Picker, Catalogues, Import.

    python scripts/replay/catalogue.py            # writes .state/replay/catalogue.quakeml

Import it into a catalogue of kind external. The analysts' picks, locations and magnitudes come with it.
"""

from __future__ import annotations

import math
from collections.abc import Iterator
from dataclasses import dataclass, field
from pathlib import Path

import dataset as ds
from obspy import UTCDateTime
from obspy.core.event import (
    Arrival,
    Catalog,
    CreationInfo,
    Event,
    Magnitude,
    Origin,
    Pick,
    QuantityError,
    ResourceIdentifier,
    WaveformStreamID,
)

KM_PER_DEG = 111.195


@dataclass(frozen=True)
class Phase:
    """An analyst's pick."""

    id: str
    station: str
    channel: str
    phase: str  # P or S
    time: float  # Unix seconds
    sigma: float | None
    used: bool  # whether the published location used it


@dataclass
class Quake:
    """A published event."""

    id: str
    time: float
    latitude: float
    longitude: float
    depth_km: float  # below sea level
    ml: float | None = None
    phases: list[Phase] = field(default_factory=list)

    @property
    def first_p(self) -> float:
        """The first P arrival, or the origin time without one."""
        return min((p.time for p in self.phases if p.phase == "P"), default=self.time)


def rows(path: Path) -> Iterator[list[str]]:
    """A table's rows. No column used here holds a space, and null values are written out, so splitting is safe."""
    with path.open() as f:
        for line in f:
            if line.strip():
                yield line.split()


def from_summit_km(latitude: float, longitude: float) -> float:
    """Distance from the summit on a flat earth."""
    lat0, lon0, _ = ds.SUMMIT
    return math.hypot((latitude - lat0) * KM_PER_DEG, (longitude - lon0) * KM_PER_DEG * math.cos(math.radians(lat0)))


def load(folder: Path | None = None, start: UTCDateTime = ds.START, end: UTCDateTime = ds.END) -> list[Quake]:
    """The volcano's events in [start, end), in order of time."""
    folder = folder or ds.DATA / "catalogue"
    quakes: dict[str, Quake] = {}
    for r in rows(folder / "origin.txt"):  # lat lon depth time orid ...
        lat, lon, depth, t = (float(x) for x in r[:4])
        near = from_summit_km(lat, lon) <= ds.RADIUS_KM and depth <= ds.MAX_DEPTH_KM
        if near and start.timestamp <= t < end.timestamp:
            quakes[r[4]] = Quake(r[4], t, lat, lon, depth)
    for r in rows(folder / "netmag.txt"):  # magid net orid evid magtype nsta magnitude ...
        if r[2] in quakes and r[4] == "ml" and float(r[6]) > -9:
            quakes[r[2]].ml = float(r[6])
    wanted: dict[str, tuple[str, str, bool]] = {}
    for r in rows(folder / "assoc.txt"):  # arid orid sta phase belief delta seaz esaz timeres timedef ...
        if r[1] in quakes and r[3] in ("P", "S"):
            wanted[r[0]] = (r[1], r[3], r[9] == "d")
    for r in rows(folder / "arrival.txt"):  # sta time arid jdate stassid chanid chan iphase stype deltim ...
        if r[2] in wanted:
            orid, phase, used = wanted[r[2]]
            sigma = float(r[9])
            quakes[orid].phases.append(Phase(r[2], r[0], r[6], phase, float(r[1]), sigma if sigma > 0 else None, used))
    for q in quakes.values():
        q.phases.sort(key=lambda p: p.time)
    return sorted(quakes.values(), key=lambda q: q.time)


def quakeml(quakes: list[Quake]) -> Catalog:
    """The events as an ObsPy catalogue."""

    def rid(kind: str, key: str) -> ResourceIdentifier:
        return ResourceIdentifier(f"smi:replay/{kind}/{key}")

    info = CreationInfo(agency_id=ds.AGENCY)
    out = Catalog(resource_id=rid("catalogue", "2009"))
    for q in quakes:
        origin = Origin(
            resource_id=rid("origin", q.id),
            time=UTCDateTime(q.time),
            latitude=q.latitude,
            longitude=q.longitude,
            depth=q.depth_km * 1000,
            evaluation_mode="manual",
            evaluation_status="reviewed",
            creation_info=info,
        )
        ev = Event(resource_id=rid("event", q.id), origins=[origin], event_type="earthquake", creation_info=info)
        ev.preferred_origin_id = origin.resource_id
        for p in q.phases:
            pick = Pick(
                resource_id=rid("pick", p.id),
                time=UTCDateTime(p.time),
                time_errors=QuantityError(uncertainty=p.sigma),
                waveform_id=WaveformStreamID(ds.NETWORK, p.station, "", p.channel),
                phase_hint=p.phase,
                evaluation_mode="manual",
            )
            ev.picks.append(pick)
            origin.arrivals.append(
                Arrival(
                    resource_id=rid("arrival", p.id),
                    pick_id=pick.resource_id,
                    phase=p.phase,
                    time_weight=1.0 if p.used else 0.0,
                )
            )
        if q.ml is not None:
            mag = Magnitude(
                resource_id=rid("magnitude", q.id),
                mag=q.ml,
                magnitude_type="ML",
                origin_id=origin.resource_id,
                creation_info=info,
            )
            ev.magnitudes.append(mag)
            ev.preferred_magnitude_id = mag.resource_id
        out.append(ev)
    return out


def main() -> None:
    """Write the QuakeML file."""
    quakes = load()
    path = ds.DATA / "catalogue.quakeml"
    quakeml(quakes).write(str(path), format="QUAKEML")
    n = sum(len(q.phases) for q in quakes)
    print(f"{len(quakes)} events with {n} picks in {path} ({path.stat().st_size / 1e6:.1f} MB)")


if __name__ == "__main__":
    main()
