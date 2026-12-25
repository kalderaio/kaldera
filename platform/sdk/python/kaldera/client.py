"""HTTP client for the platform's data APIs.

Standard library only. ObsPy is imported only by the methods that return ObsPy objects, so the SDK installs and
type-checks without it.
"""

from __future__ import annotations

import io
import json
import os
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Iterable, Iterator, Sequence
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import TYPE_CHECKING, Any, Literal, Protocol, Union, runtime_checkable

from .data import DataMixin
from .hub import HubToken

if TYPE_CHECKING:
    from obspy import Inventory, Stream

__all__ = [
    "AppendResult",
    "Client",
    "Event",
    "NoData",
    "NoDataError",
    "PlatformError",
    "TimeLike",
    "merge_automatic",
    "parse_sid",
]

#: A catalogue event, as the events service returns it: JSON fields with RFC 3339 times as strings.
Event = dict[str, Any]


@runtime_checkable
class _UTCDateTimeLike(Protocol):
    """What the SDK needs from obspy.UTCDateTime, without importing ObsPy."""

    @property
    def datetime(self) -> datetime: ...


#: A time the SDK accepts: an ISO 8601 string in UTC, a datetime (naive means UTC), or an obspy.UTCDateTime.
TimeLike = Union[str, datetime, _UTCDateTimeLike]

WaveformFormat = Literal["miniseed", "miniseed3"]
StationLevel = Literal["network", "station", "channel", "response"]


class PlatformError(Exception):
    """A request the platform refused or could not serve."""

    def __init__(self, status: int, message: str) -> None:
        super().__init__(f"HTTP {status}: {message.strip()}")
        self.status = status


class NoDataError(PlatformError):
    """No data matches the request (FDSN 204, or 404 with nodata=404)."""


#: Alias of NoDataError, for compatibility.
NoData = NoDataError


@dataclass(frozen=True)
class AppendResult:
    """What the platform did with an appended series."""

    accepted: int
    rejected: int


def _utc(t: TimeLike) -> datetime:
    if isinstance(t, str):
        parsed = datetime.fromisoformat(t.replace("Z", "+00:00"))
        return parsed if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)
    if isinstance(t, datetime):
        return t if t.tzinfo else t.replace(tzinfo=timezone.utc)
    if isinstance(t, _UTCDateTimeLike):
        return t.datetime.replace(tzinfo=timezone.utc)
    raise TypeError(f"unsupported time {t!r}")


def parse_sid(sid: str) -> tuple[str, str, str, str]:
    """(network, station, location, channel) of an FDSN source identifier such as FDSN:XX_ST01_00_H_H_Z."""
    if not sid.startswith("FDSN:"):
        raise ValueError(f"not an FDSN source identifier: {sid!r}")
    parts = sid[5:].split("_")
    if len(parts) != 6:
        raise ValueError(f"not an FDSN source identifier with a band, source and subsource: {sid!r}")
    net, sta, loc, band, source, sub = parts
    return net, sta, loc, band + source + sub


SAME_ONSET_S = 2.0  # two events of one method starting this close together are one event


def merge_automatic(existing: Event, new: Event) -> Event:
    """The update that merges a new automatic detection into an existing automatic event (see post_automatic)."""
    a0, b0 = _utc(existing["time"]), _utc(new["time"])
    a1 = a0 + timedelta(seconds=float(existing["duration_s"]))
    b1 = b0 + timedelta(seconds=float(new["duration_s"]))
    start, end = min(a0, b0), max(a1, b1)
    picks: dict[tuple[str, str], dict[str, Any]] = {}
    for p in existing.get("picks") or []:
        picks[(p["sid"], p["phase"])] = {
            k: p[k]
            for k in (
                "id",
                "sid",
                "phase",
                "time",
                "uncertainty_s",
                "probability",
                "polarity",
                "onset",
                "mode",
                "method",
            )
            if k in p
        }
    for p in new.get("picks") or []:
        key = (p["sid"], p["phase"])
        old = picks.get(key)
        better = p.get("probability") is not None and (old or {}).get("probability") is None
        better = better or (p.get("uncertainty_s") is not None and (old or {}).get("uncertainty_s") is None)
        if old is None or better:
            picks[key] = dict(p)
    methods = sorted({m for x in (existing.get("method"), new.get("method")) if x for m in str(x).split("+")})
    notes = [n for n in (existing.get("note"), new.get("note")) if n]
    first = min(picks.values(), key=lambda p: _utc(p["time"]))["sid"] if picks else existing.get("first_station", "")
    return {
        "volcano": existing["volcano"],
        "time": rfc3339(start),
        "duration_s": round((end - start).total_seconds(), 2),
        "type": existing["type"],
        "evaluation_mode": "automatic",
        "evaluation_status": "preliminary",
        "first_station": first,
        "method": "+".join(methods),
        "note": " | ".join(dict.fromkeys(notes))[:3900],
        "picks": sorted(picks.values(), key=lambda p: (_utc(p["time"]), p["sid"])),
    }


def fdsn_time(t: TimeLike) -> str:
    """A time as FDSN web services expect it: UTC, without an offset, with microseconds."""
    return _utc(t).astimezone(timezone.utc).replace(tzinfo=None).strftime("%Y-%m-%dT%H:%M:%S.%f")


def rfc3339(t: TimeLike) -> str:
    """A time as RFC 3339 in UTC, as the platform's JSON APIs expect it."""
    return _utc(t).astimezone(timezone.utc).isoformat().replace("+00:00", "Z")


class Client(DataMixin):
    """Reads and writes platform data with one token.

    fdsn_url    FDSN web services root, default $KALDERA_FDSN_URL or http://localhost:8088
    ingest_url  ingest service, default $KALDERA_INGEST_URL or http://localhost:8081
    token       bearer token, default $KALDERA_TOKEN; in a notebook started by the platform's JupyterHub, the
                person's token, fetched from the hub
    producer    producer ID for append(), default $KALDERA_PRODUCER: the name of the token's service:<name>
    events_url  event catalogue, default $KALDERA_EVENTS_URL or http://localhost:8099
    data_url    data API (telemetry, segment files), default $KALDERA_DATA_URL or http://localhost:8085
    registry_url  registry, default $KALDERA_REGISTRY_URL or http://localhost:8082
    health_url  health service, default $KALDERA_HEALTH_URL or http://localhost:8095
    alarms_url  alarms service, default $KALDERA_ALARMS_URL or http://localhost:8119
    """

    def __init__(
        self,
        fdsn_url: str | None = None,
        ingest_url: str | None = None,
        token: str | None = None,
        producer: str | None = None,
        timeout: float = 60.0,
        events_url: str | None = None,
        data_url: str | None = None,
        registry_url: str | None = None,
        health_url: str | None = None,
        alarms_url: str | None = None,
    ) -> None:
        self.fdsn_url = (fdsn_url or os.environ.get("KALDERA_FDSN_URL", "http://localhost:8088")).rstrip("/")
        self.ingest_url = (ingest_url or os.environ.get("KALDERA_INGEST_URL", "http://localhost:8081")).rstrip("/")
        self._token = token or os.environ.get("KALDERA_TOKEN", "")
        self._hub: HubToken | None = None
        hub_url, hub_token = os.environ.get("JUPYTERHUB_API_URL", ""), os.environ.get("JUPYTERHUB_API_TOKEN", "")
        if not self._token and hub_url and hub_token:
            self._hub = HubToken(hub_url, hub_token)
        self.producer = producer or os.environ.get("KALDERA_PRODUCER", "")
        self.events_url = (events_url or os.environ.get("KALDERA_EVENTS_URL", "http://localhost:8099")).rstrip("/")
        self.data_url = (data_url or os.environ.get("KALDERA_DATA_URL", "http://localhost:8085")).rstrip("/")
        self.registry_url = (registry_url or os.environ.get("KALDERA_REGISTRY_URL", "http://localhost:8082")).rstrip(
            "/"
        )
        self.health_url = (health_url or os.environ.get("KALDERA_HEALTH_URL", "http://localhost:8095")).rstrip("/")
        self.alarms_url = (alarms_url or os.environ.get("KALDERA_ALARMS_URL", "http://localhost:8119")).rstrip("/")
        self.timeout = timeout

    @property
    def token(self) -> str:
        """The bearer token requests carry."""
        return self._hub.get() if self._hub else self._token

    @token.setter
    def token(self, value: str) -> None:
        self._token, self._hub = value, None

    # --- HTTP -----------------------------------------------------------------------------------

    def _request(
        self, method: str, url: str, body: bytes | None = None, headers: dict[str, str] | None = None
    ) -> bytes:
        token = self.token
        h = {"Authorization": f"Bearer {token}"} if token else {}
        h.update(headers or {})
        req = urllib.request.Request(url, data=body, method=method, headers=h)
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as resp:
                if resp.status == 204:
                    raise NoDataError(204, "no data matches the request")
                data: bytes = resp.read()
                return data
        except urllib.error.HTTPError as e:
            msg = e.read().decode("utf-8", "replace")
            if e.code == 404 and msg.startswith("Error 404"):
                raise NoDataError(404, msg) from None
            raise PlatformError(e.code, msg) from None

    # --- waveforms ------------------------------------------------------------------------------

    def get_waveforms_bytes(
        self,
        network: str,
        station: str,
        location: str,
        channel: str,
        starttime: TimeLike,
        endtime: TimeLike,
        format: WaveformFormat = "miniseed",
    ) -> bytes:
        """Raw miniSEED for a selection: "miniseed" (2.4, any reader) or "miniseed3" (as stored)."""
        q = {
            "network": network,
            "station": station,
            "location": location or "--",
            "channel": channel,
            "starttime": fdsn_time(starttime),
            "endtime": fdsn_time(endtime),
            "format": format,
        }
        return self._request("GET", f"{self.fdsn_url}/fdsnws/dataselect/1/query?{urllib.parse.urlencode(q)}")

    def get_waveforms(
        self, network: str, station: str, location: str, channel: str, starttime: TimeLike, endtime: TimeLike
    ) -> Stream:
        """An obspy.Stream for a selection. Codes accept FDSN wildcards (* and ?) and comma lists."""
        from obspy import read

        data = self.get_waveforms_bytes(network, station, location, channel, starttime, endtime)
        return read(io.BytesIO(data), format="MSEED")

    def get_waveforms_bulk(self, selections: Iterable[Sequence[str | TimeLike]]) -> Stream:
        """An obspy.Stream for many (net, sta, loc, cha, start, end) selections in one request."""
        from obspy import read

        lines = []
        for sel in selections:
            net, sta, loc, cha, t0, t1 = sel
            lines.append(f"{net} {sta} {loc or '--'} {cha} {fdsn_time(t0)} {fdsn_time(t1)}")
        data = self._request("POST", f"{self.fdsn_url}/fdsnws/dataselect/1/query", "\n".join(lines).encode())
        return read(io.BytesIO(data), format="MSEED")

    # --- metadata -------------------------------------------------------------------------------

    def get_stations_xml(self, level: StationLevel = "station", **selection: str | TimeLike) -> bytes:
        """StationXML 1.2. selection: network, station, location, channel, starttime, endtime."""
        q: dict[str, str] = {"level": level}
        for k, v in selection.items():
            q[k] = fdsn_time(v) if k in ("starttime", "endtime") else str(v)
        return self._request("GET", f"{self.fdsn_url}/fdsnws/station/1/query?{urllib.parse.urlencode(q)}")

    def get_stations(self, level: StationLevel = "station", **selection: str | TimeLike) -> Inventory:
        """An obspy.Inventory."""
        from obspy import read_inventory

        return read_inventory(io.BytesIO(self.get_stations_xml(level=level, **selection)), format="STATIONXML")

    # --- derived streams ------------------------------------------------------------------------

    def append(self, sid: str, start: TimeLike, sample_rate: float, samples: Sequence[int]) -> AppendResult:
        """Publish integer samples of a derived stream (for example RSAM). The stream must be in the registry.

        The platform stores the series as miniSEED 3. The same call repeated stores nothing new, so retries are
        safe. Raises PlatformError when the platform rejects the series.
        """
        if not self.producer:
            raise ValueError("producer is required for append (KALDERA_PRODUCER)")
        if sample_rate <= 0:
            raise ValueError("sample_rate must be positive")
        body = json.dumps(
            {"sid": sid, "start": rfc3339(start), "sample_rate": sample_rate, "samples": [int(v) for v in samples]}
        )
        out = self._request(
            "POST",
            f"{self.ingest_url}/v1/streams:append",
            body.encode(),
            {"Content-Type": "application/json", "X-Producer-Id": self.producer},
        )
        res = json.loads(out)
        result = AppendResult(accepted=int(res.get("accepted", 0)), rejected=int(res.get("rejected", 0)))
        if result.rejected:
            raise PlatformError(422, f"{sid}: the platform dead-lettered the series; check the stream registry")
        return result

    # --- health -------------------------------------------------------------------------------

    def report_heartbeat(self, instance: str, started_at: TimeLike, build: dict[str, str]) -> None:
        """Tell the health service this service runs build ({release, commit, inputs}, as kaldera.version.info()
        gives it) on instance since started_at. The service is the token's service:<name>."""
        body = json.dumps({**build, "instance": instance, "started_at": rfc3339(started_at)}).encode()
        try:
            self._request("POST", f"{self.health_url}/v1/health/heartbeats", body, {"Content-Type": "application/json"})
        except NoDataError as e:
            if e.status != 204:
                raise

    # --- alarms -------------------------------------------------------------------------------

    def signal(self, body: dict[str, Any]) -> dict[str, Any] | None:
        """Raise or clear a condition in the alarms service (signaller on the platform): {key, state: raise | clear,
        severity, title, detail, source_ref, subject}. One alarm stands per key while the condition holds. Returns the
        alarm, or None when there was none to clear."""
        raw = self._request(
            "POST", f"{self.alarms_url}/v1/signals", json.dumps(body).encode(), {"Content-Type": "application/json"}
        )
        out: dict[str, Any] | None = json.loads(raw)["alarm"]
        return out

    # --- event catalogue -------------------------------------------------------------

    def _json(
        self, method: str, path: str, body: dict[str, Any] | None = None, headers: dict[str, str] | None = None
    ) -> dict[str, Any]:
        data = None if body is None else json.dumps(body).encode()
        h = {"Content-Type": "application/json"}
        h.update(headers or {})
        out: dict[str, Any] = json.loads(self._request(method, f"{self.events_url}{path}", data, h))
        return out

    def volcanoes(self) -> list[dict[str, Any]]:
        """The catalogues: each volcano's id, name, time zone and magnitude settings."""
        out: list[dict[str, Any]] = self._json("GET", "/v1/volcanoes")["volcanoes"]
        return out

    def catalogues(self, archived: bool = False) -> list[dict[str, Any]]:
        """The catalogues the token may read, main first: id, name, kind, volcanoes, visibility, settings, members."""
        path = "/v1/catalogues?archived=true" if archived else "/v1/catalogues"
        out: list[dict[str, Any]] = self._json("GET", path)["catalogues"]
        return out

    def copy_to_catalogue(
        self,
        catalogue: str,
        events: Sequence[str] = (),
        from_catalogue: str = "",
        filter: dict[str, Any] | None = None,
    ) -> list[str]:
        """Copy events into a catalogue (picker role there): by id, or a selection of from_catalogue with filter
        {start, end, volcano, types, statuses}. At most 5000 per call. Returns the new events' ids."""
        body: dict[str, Any] = {"events": list(events)} if events else {}
        if filter is not None:
            body["filter"] = {k: rfc3339(v) if k in ("start", "end") else v for k, v in filter.items()}
            if from_catalogue:
                body["from_catalogue"] = from_catalogue
        path = f"/v1/catalogues/{urllib.parse.quote(catalogue)}/copy"
        out: list[str] = self._json("POST", path, body)["created"]
        return out

    def propose_event(self, event_id: str, note: str = "") -> Event:
        """Propose an event of a research or training catalogue to main (reviewer role there); returns main's event."""
        return self._json("POST", f"/v1/events/{urllib.parse.quote(event_id)}/propose", {"note": note} if note else {})

    def list_events(
        self,
        volcano: str,
        start: TimeLike,
        end: TimeLike,
        types: Sequence[str] = (),
        status: Sequence[str] = (),
        mode: str = "",
        catalogue: str = "main",
    ) -> list[Event]:
        """Every event of a volcano in one catalogue in [start, end), newest first, following the pages."""
        q = {"volcano": volcano, "start": rfc3339(start), "end": rfc3339(end), "limit": "1000"}
        if catalogue != "main":
            q["catalogue"] = catalogue
        if types:
            q["type"] = ",".join(types)
        if status:
            q["status"] = ",".join(status)
        if mode:
            q["mode"] = mode
        out: list[Event] = []
        while True:
            page = self._json("GET", f"/v1/events?{urllib.parse.urlencode(q)}")
            out.extend(page["events"])
            if not page.get("next"):
                return out
            q["before"] = page["next"]

    def get_event(self, event_id: str) -> Event:
        """One event, with its picks and amplitudes."""
        return self._json("GET", f"/v1/events/{urllib.parse.quote(event_id)}")

    def create_event(self, event: Event) -> Event:
        """Create an event (analyst on the catalogue). Fields: catalogue (default main), volcano, time, duration_s,
        type, picks, …"""
        return self._json("POST", "/v1/events", event)

    def update_event(self, event_id: str, version: int, event: Event) -> Event:
        """Replace an event's editable fields and picks (its editor). Raises PlatformError 412 when someone changed it
        since version."""
        return self._json("PUT", f"/v1/events/{urllib.parse.quote(event_id)}", event, {"If-Match": f'"{version}"'})

    def delete_event(self, event_id: str, version: int) -> Event:
        """Mark an event deleted (its editor; a reviewed or final event needs a reviewer). Raises PlatformError 412
        when someone changed it since version."""
        return self._json("DELETE", f"/v1/events/{urllib.parse.quote(event_id)}", None, {"If-Match": f'"{version}"'})

    def post_automatic(self, event: Event, tolerance_s: float = 5.0, separate: bool = False) -> tuple[str, Event]:
        """Post an automatic detection without duplicating one another detector already posted.

        If a preliminary automatic event overlaps this one (its window widened by tolerance_s), the two are merged:
        the window becomes their union, picks are combined per stream and phase (a pick with an uncertainty, as a
        machine-learning picker gives, replaces one without), and the methods are listed together. Of several, the one
        starting nearest is taken. Otherwise the event is created. An analyst's event is never touched. Returns
        ("created" | "merged", event).

        separate says the event has an onset of its own although the one before it may still be going, as in a swarm:
        it is merged only into an event starting within tolerance_s, and within SAME_ONSET_S if the same method
        already made that one.
        """
        t0 = _utc(event["time"])
        t1 = t0 + timedelta(seconds=float(event["duration_s"]))
        lo, hi = t0 - timedelta(seconds=tolerance_s), t1 + timedelta(seconds=tolerance_s)
        for _attempt in range(3):
            near = self.list_events(
                event["volcano"],
                lo - timedelta(minutes=10),
                hi,
                status=["preliminary"],
                mode="automatic",
                catalogue=event.get("catalogue", "main"),
            )
            overlapping = []
            for ev in near:
                s0 = _utc(ev["time"])
                s1 = s0 + timedelta(seconds=float(ev["duration_s"]))
                apart = abs((s0 - t0).total_seconds())
                if separate:
                    own = event.get("method") in str(ev.get("method") or "").split("+")
                    if apart > (SAME_ONSET_S if own else tolerance_s):
                        continue
                if s0 <= hi and s1 >= lo:
                    overlapping.append((apart, ev))
            match = min(overlapping, key=lambda o: o[0])[1] if overlapping else None
            if match is None:
                return "created", self.create_event(event)
            try:
                return "merged", self.update_event(match["id"], int(match["version"]), merge_automatic(match, event))
            except PlatformError as e:
                if e.status != 412:
                    raise
        raise PlatformError(412, "the overlapping event kept changing; not merged")

    def put_origin(self, event_id: str, location: dict[str, Any]) -> Event:
        """Write a hypocentre (locator on the catalogue): {based_on_version, origin, arrivals}.

        Raises PlatformError with status 409 when the event changed since that version.
        """
        return self._json("PUT", f"/v1/events/{urllib.parse.quote(event_id)}/origin", location)

    def put_moment_tensor(self, event_id: str, body: dict[str, Any]) -> Event:
        """Add a moment tensor to the event (measurer on the catalogue); the newest becomes preferred unless a
        reviewer chose one."""
        return self._json("POST", f"/v1/events/{urllib.parse.quote(event_id)}/moment-tensors", body)

    def post_picks(
        self, volcano: str, picks: Sequence[dict[str, Any]], catalogue: str = "main"
    ) -> list[dict[str, Any]]:
        """Store a picker's picks, associated with an event or not (analyst on the catalogue), at most 500 per call.
        Returns them with their ids, in order; an event links them later by id."""
        body = {"catalogue": catalogue, "volcano": volcano, "picks": list(picks)}
        out: list[dict[str, Any]] = self._json("POST", "/v1/picks", body)["picks"]
        return out

    def list_picks(
        self,
        volcano: str,
        start: TimeLike,
        end: TimeLike,
        state: str = "all",
        sid: str = "",
        catalogue: str = "main",
    ) -> list[dict[str, Any]]:
        """A volcano's picks in [start, end) (at most 2 days), oldest first, each with event_ids, the live events that
        link it; state unassociated (none links it), associated or all."""
        q = {"volcano": volcano, "start": rfc3339(start), "end": rfc3339(end), "state": state}
        if sid:
            q["sid"] = sid
        if catalogue != "main":
            q["catalogue"] = catalogue
        out: list[dict[str, Any]] = self._json("GET", f"/v1/picks?{urllib.parse.urlencode(q)}")["picks"]
        return out

    def hypocenters(
        self,
        volcano: str,
        start: TimeLike,
        end: TimeLike,
        origin: str = "",
        origins: str = "",
        catalogue: str = "main",
    ) -> list[dict[str, Any]]:
        """Located events in [start, end), oldest first: the preferred origin; with origin the best of one kind
        (manual, relocated, absolute, homogeneous); with origins="all" one row per event and method."""
        q = {"volcano": volcano, "start": rfc3339(start), "end": rfc3339(end)}
        if catalogue != "main":
            q["catalogue"] = catalogue
        if origin:
            q["origin"] = origin
        if origins:
            q["origins"] = origins
        out: list[dict[str, Any]] = self._json("GET", f"/v1/hypocenters?{urllib.parse.urlencode(q)}")["rows"]
        return out

    def put_measurements(self, event_id: str, measurements: dict[str, Any]) -> Event:
        """Write amplitudes, magnitudes and energy (measurer on the catalogue) for the event at based_on_version.

        measurements may carry magnitudes: [{type, value, method, station_count, uncertainty}]. Without magnitude,
        the service makes the first of the volcano's magnitude order the preferred one.
        Raises PlatformError with status 409 when the event changed since that version.
        """
        return self._json("PUT", f"/v1/events/{urllib.parse.quote(event_id)}/measurements", measurements)

    def set_classification(
        self,
        event_id: str,
        based_on_version: int,
        suggested_type: str,
        confidence: float,
        method: str = "rules",
        probabilities: dict[str, float] | None = None,
        features: dict[str, float] | None = None,
        signal_class: str = "",
        model: str = "",
    ) -> Event:
        """Write a suggested type (classifier on the catalogue) for the event at based_on_version.

        The event's own type is unchanged.

        Raises PlatformError with status 409 when the event changed since that version.
        """
        body = {
            "based_on_version": based_on_version,
            "suggested_type": suggested_type,
            "confidence": confidence,
            "probabilities": probabilities or {},
            "signal_class": signal_class,
            "features": features or {},
            "method": method,
            "model": model,
        }
        return self._json("PUT", f"/v1/events/{urllib.parse.quote(event_id)}/classification", body)

    def seismicity_statistics(
        self,
        volcano: str,
        start: TimeLike,
        end: TimeLike,
        types: Sequence[str] = (),
        magnitude_type: str = "",
        window: int = 100,
        step: int = 10,
        catalogue: str = "main",
    ) -> dict[str, Any]:
        """Frequency-magnitude distribution, Mc, b-value (overall and over windows of events) and cumulative energy
        and Benioff strain per type, for one magnitude type (default: the volcano's first preference)."""
        q: list[tuple[str, str]] = [
            ("volcano", volcano),
            ("start", rfc3339(start)),
            ("end", rfc3339(end)),
            ("window", str(window)),
            ("step", str(step)),
        ]
        q += [("type", t) for t in types]
        if magnitude_type:
            q.append(("magnitude_type", magnitude_type))
        if catalogue != "main":
            q.append(("catalogue", catalogue))
        return self._json("GET", f"/v1/seismicity/statistics?{urllib.parse.urlencode(q)}")

    def event_changes(
        self, volcano: str = "", timeout: float = 60.0, catalogue: str = "main"
    ) -> Iterator[tuple[str, Event]]:
        """Follow a catalogue's changes (catalogue="*": every one the token may read): yields (action, event) with
        action create, update, delete, restore, measure, locate, classify, prefer or invert (and alert, assessment,
        level for main). The server pings every 15 s, so a read that waits longer than timeout means the connection
        is lost and raises; the caller reconnects (and should re-read anything it may have missed)."""
        params = {"volcano": volcano} if volcano else {}
        if catalogue != "main":
            params["catalogue"] = catalogue
        q = urllib.parse.urlencode(params)
        h = {"Authorization": f"Bearer {self.token}", "Accept": "text/event-stream"}
        req = urllib.request.Request(f"{self.events_url}/v1/events/stream?{q}", headers=h)
        try:
            resp = urllib.request.urlopen(req, timeout=timeout)
        except urllib.error.HTTPError as e:
            raise PlatformError(e.code, e.read().decode("utf-8", "replace")) from None
        with resp:
            action, data = "", ""
            for raw in resp:
                line = raw.decode("utf-8").rstrip("\r\n")
                if line.startswith("event: "):
                    action = line[7:]
                elif line.startswith("data: "):
                    data += line[6:]
                elif not line:
                    if action and data:
                        yield action, json.loads(data)
                    action, data = "", ""
