"""The HTTP API of contracts/openapi/asl.yaml: routes, the permission each needs, and the rules."""

from __future__ import annotations

import json
import math
import re
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from typing import Any
from urllib.parse import unquote

import numpy as np

from . import alarms
from .authz import Caller
from .calibrate import MAX_EVENTS, MIN_EVENTS, CodaParams
from .locate import surface
from .pipeline import Pipeline
from .settings import Tuning
from .store import Calibration, DrRow, Location, Store, new_id

READ = "asl.sources.read"
CALIBRATE = "asl.calibrations.run"
BASE = "//asl.kaldera.io/"
MAX_RANGE = timedelta(days=31)
MAX_POINTS = 5000


class ApiError(Exception):
    """An error with its HTTP status."""

    def __init__(self, status: int, message: str) -> None:
        super().__init__(message)
        self.status = status
        self.message = message


@dataclass
class Request:
    """What a handler sees."""

    query: dict[str, list[str]]
    params: dict[str, str]
    body: Any
    caller: Caller
    status: int = 200
    extra: dict[str, Any] = field(default_factory=dict)

    def q(self, key: str) -> str | None:
        """The first value of a query parameter, or None."""
        v = self.query.get(key)
        return v[0] if v else None


@dataclass
class Reply:
    """A status and a JSON body (None for no content)."""

    status: int
    body: Any = None


Handler = Callable[[Request], Any]


def _finite(v: Any) -> Any:  # noqa: ANN401
    if isinstance(v, float):
        return v if math.isfinite(v) else None
    if isinstance(v, dict):
        return {k: _finite(x) for k, x in v.items()}
    if isinstance(v, list):
        return [_finite(x) for x in v]
    return v


def encode(body: Any) -> bytes:  # noqa: ANN401
    """JSON, with NaN and infinities as null."""
    try:
        return json.dumps(body, separators=(",", ":"), allow_nan=False, default=str).encode()
    except ValueError:
        return json.dumps(_finite(body), separators=(",", ":"), default=str).encode()


def iso(t: datetime | None) -> str | None:
    """RFC 3339 in UTC."""
    return None if t is None else t.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")


def rnd(x: float | None, digits: int = 4) -> float | None:
    """A finite number rounded, or None."""
    return None if x is None or not math.isfinite(x) else round(float(x), digits)


def parse_time(s: str | None, name: str, default: datetime) -> datetime:
    """An RFC 3339 time; 400 when malformed."""
    if not s:
        return default
    try:
        t = datetime.fromisoformat(s.replace("Z", "+00:00"))
    except ValueError as e:
        raise ApiError(400, f"{name} must be an RFC 3339 time") from e
    return t if t.tzinfo else t.replace(tzinfo=timezone.utc)


def _obj(b: Any) -> dict[str, Any]:  # noqa: ANN401
    if not isinstance(b, dict):
        raise ApiError(400, "the body must be a JSON object")
    return b


def location_out(r: Location, amplitudes: bool = False) -> dict[str, Any]:
    """A located window in the API's form."""
    out: dict[str, Any] = {
        "time": iso(r.time),
        "window_s": r.window_s,
        "lat": round(r.lat, 6),
        "lon": round(r.lon, 6),
        "e_m": round(r.e_m, 1),
        "n_m": round(r.n_m, 1),
        "elevation_m": round(r.elevation_m, 1),
        "a0": rnd(r.a0, 5),
        "misfit": rnd(r.misfit),
        "stations": r.stations,
        "semi_major_m": round(r.semi_major_m, 1),
        "semi_minor_m": round(r.semi_minor_m, 1),
        "azimuth_deg": round(r.azimuth_deg, 1),
        "at_edge": r.at_edge,
    }
    if amplitudes:
        out["amplitudes"] = r.amplitudes
    return out


def calibration_out(c: Calibration, full: bool = True) -> dict[str, Any]:
    """A calibration in the API's form."""
    out: dict[str, Any] = {
        "name": f"{BASE}calibrations/{c.id}",
        "id": c.id,
        "volcano": c.volcano,
        "events": len(c.events),
        "params": c.params,
        "status": c.status,
        "review": c.review,
        "created_by": c.created_by,
        "created_at": iso(c.created_at),
        "finished_at": iso(c.finished_at),
        "reviewed_by": c.reviewed_by,
        "reviewed_at": iso(c.reviewed_at),
        "note": c.note,
        "error": c.error,
        "factors": c.factors,
        "previous": c.previous,
    }
    if full:
        out["event_ids"] = c.events
        out["per_event"] = c.per_event
    return out


class Api:
    """Route table and handlers."""

    def __init__(
        self,
        store: Store,
        pipeline: Pipeline,
        tunings: Callable[[], dict[str, Tuning]],
        names: Callable[[], dict[str, str]] | None = None,
        now: Callable[[], datetime] | None = None,
        wake: Callable[[], None] | None = None,
    ) -> None:
        self.store = store
        self.pipeline = pipeline
        self.tunings = tunings
        self.names = names or (lambda: {})
        self.now = now or (lambda: datetime.now(timezone.utc))
        self.wake = wake or (lambda: None)
        self.routes: list[tuple[str, re.Pattern[str], str, Handler]] = []
        r = self.route
        r("GET", "/v1/volcanoes", READ, self.volcanoes)
        r("GET", "/v1/volcanoes/{id}/grid", READ, self.grid)
        r("GET", "/v1/summary", READ, self.summary)
        r("GET", "/v1/locations", READ, self.locations)
        r("GET", "/v1/surface", READ, self.surface)
        r("GET", "/v1/dr", READ, self.dr)
        r("GET", "/v1/calibrations", READ, self.calibrations)
        r("POST", "/v1/calibrations", CALIBRATE, self.create_calibration)
        r("GET", "/v1/calibrations/{id}", READ, self.calibration)
        r("POST", "/v1/calibrations/{id}/review", CALIBRATE, self.review)
        r("GET", "/v1/alarms", READ, self.alarms)

    def route(self, method: str, pattern: str, permission: str, handler: Handler) -> None:
        """Add a route; {name} matches one path segment."""
        rx = re.compile("^" + re.sub(r"\{(\w+)\}", r"(?P<\1>[^/]+)", pattern) + "$")
        self.routes.append((method, rx, permission, handler))

    def match(self, method: str, path: str) -> tuple[str, Handler, dict[str, str]] | str | None:
        """The permission, handler and path parameters; "method" when only the method is wrong; None for 404."""
        seen = False
        for m, rx, perm, h in self.routes:
            g = rx.match(path)
            if g:
                if m == method:
                    return perm, h, {k: unquote(v) for k, v in g.groupdict().items()}
                seen = True
        return "method" if seen else None

    def refresh(self) -> None:
        """Nothing is cached between requests."""

    # --- helpers -------------------------------------------------------------------------------

    def tune(self, volcano: str | None) -> Tuning:
        """The volcano the request names (the only active one, when there is one); 400 or 404 otherwise."""
        ts = self.tunings()
        if not volcano:
            on = sorted(v for v, t in ts.items() if t.active)
            if len(on) == 1:
                return ts[on[0]]
            raise ApiError(400, "volcano is required")
        if volcano not in ts:
            raise ApiError(404, f"unknown volcano {volcano}")
        return ts[volcano]

    def range(self, req: Request, default: timedelta) -> tuple[datetime, datetime]:
        """[start, end) from the query: end defaults to now, start to end - default; at most 31 days."""
        end = parse_time(req.q("end"), "end", self.now())
        start = parse_time(req.q("start"), "start", end - default)
        if start >= end:
            raise ApiError(400, "start must be before end")
        if end - start > MAX_RANGE:
            raise ApiError(400, "the range is at most 31 days")
        return start, end

    def cal(self, cal_id: str) -> Calibration:
        """A calibration; 404 when unknown."""
        c = self.store.calibration(cal_id)
        if c is None:
            raise ApiError(404, "calibration not found")
        return c

    # --- handlers ------------------------------------------------------------------------------

    def volcanoes(self, req: Request) -> Any:  # noqa: ANN401
        """Every volcano with its ASL and DR settings."""
        names = self.names()
        out = []
        for vid, t in sorted(self.tunings().items()):
            last = self.store.location_at(vid, self.now())
            out.append(
                {
                    "id": vid,
                    "display_name": names.get(vid, vid),
                    "active": t.active,
                    "summit": None if t.summit is None else vars(t.summit),
                    "settings": t.out(),
                    "last_location": iso(last.time) if last else None,
                }
            )
        return {"volcanoes": out}

    def grid(self, req: Request) -> Any:  # noqa: ANN401
        """The volcano's grid, terrain source and stations as the service uses them."""
        t = self.tune(req.params["id"])
        if t.summit is None:
            raise ApiError(422, "the volcano has no location.summit in its settings")
        try:
            m = self.pipeline.model(t)
        except OSError as e:
            raise ApiError(503, f"stations or terrain not readable: {e}") from e
        if m is None:
            raise ApiError(422, "none of the volcano's ASL stations has the channel")
        half = t.grid.half_width_km * 1000
        z = m.grid.z
        return {
            "volcano": t.volcano,
            "summit": vars(t.summit),
            "side": m.grid.side,
            "spacing_m": round(m.grid.spacing, 2),
            "half_width_m": half,
            "terrain": m.grid.source,
            "elevation_range_m": [round(float(np.min(z)), 1), round(float(np.max(z)), 1)],
            "stations": [
                {
                    "code": s.code,
                    "lat": s.lat,
                    "lon": s.lon,
                    "elevation_m": s.elevation_m,
                    "e_m": round(s.e, 1),
                    "n_m": round(s.n, 1),
                    "site_factor": t.site(s.code),
                }
                for s in m.stations
            ],
            "model": {
                "wave": t.wave,
                "spreading": t.spreading,
                "q": t.q,
                "speed_km_s": t.speed_km_s,
                "frequency_hz": round(t.centre_hz, 3),
                "attenuation_per_km": round(t.attenuation_per_m * 1000, 5),
            },
        }

    def locations(self, req: Request) -> Any:  # noqa: ANN401
        """The source track in a range, thinned to at most 5000 windows."""
        t = self.tune(req.q("volcano"))
        start, end = self.range(req, timedelta(hours=6))
        rows = self.store.locations(t.volcano, start, end)
        max_misfit = req.q("max_misfit")
        if max_misfit:
            try:
                lim = float(max_misfit)
            except ValueError as e:
                raise ApiError(400, "max_misfit must be a number") from e
            rows = [r for r in rows if r.misfit <= lim]
        if req.q("edge") != "true":
            rows = [r for r in rows if not r.at_edge]
        total = len(rows)
        if total > MAX_POINTS:
            idx = np.linspace(0, total - 1, MAX_POINTS).round().astype(int)
            rows = [rows[i] for i in sorted(set(idx.tolist()))]
        amps = req.q("amplitudes") == "true"
        return {
            "volcano": t.volcano,
            "start": iso(start),
            "end": iso(end),
            "total": total,
            "locations": [location_out(r, amps) for r in rows],
        }

    def surface(self, req: Request) -> Any:  # noqa: ANN401
        """The misfit at every node for the window at (or just before) time."""
        t = self.tune(req.q("volcano"))
        at = parse_time(req.q("time"), "time", self.now())
        row = self.store.location_at(t.volcano, at)
        if row is None:
            raise ApiError(404, "no located window at or before that time")
        m = self.pipeline.model(t)
        if m is None:
            raise ApiError(422, "the volcano has no usable stations")
        a = np.array([row.amplitudes.get(c, np.nan) for c in m.codes], dtype=np.float64)
        sf = surface(a, m.log_g, m.site)
        best = int(np.nanargmin(sf)) if np.isfinite(sf).any() else None
        return {
            "volcano": t.volcano,
            "time": iso(row.time),
            "side": m.grid.side,
            "spacing_m": round(m.grid.spacing, 2),
            "e0_m": round(float(m.grid.e[0]), 1),
            "n0_m": round(float(m.grid.n[0]), 1),
            "best": best,
            "misfit": [rnd(float(x), 3) for x in sf],
            "location": location_out(row, True),
        }

    def dr(self, req: Request) -> Any:  # noqa: ANN401
        """Each station's reduced displacement, and the network median, per minute."""
        t = self.tune(req.q("volcano"))
        start, end = self.range(req, timedelta(hours=24))
        rows = self.store.dr(t.volcano, start, end, req.q("station") or None)
        by: dict[str, list[DrRow]] = {}
        minute: dict[datetime, list[DrRow]] = {}
        for r in rows:
            by.setdefault(r.station, []).append(r)
            minute.setdefault(r.time, []).append(r)
        times = sorted(minute)
        return {
            "volcano": t.volcano,
            "wave": t.wave,
            "start": iso(start),
            "end": iso(end),
            "stations": [
                {
                    "station": s,
                    "t": [iso(r.time) for r in rs],
                    "body_cm2": [rnd(r.body_cm2, 3) for r in rs],
                    "surface_cm2": [rnd(r.surface_cm2, 3) for r in rs],
                    "distance_m": rnd(rs[-1].distance_m, 0),
                    "located_share": round(sum(r.located for r in rs) / len(rs), 3),
                }
                for s, rs in sorted(by.items())
            ],
            "network": {
                "t": [iso(x) for x in times],
                "body_cm2": [rnd(float(np.median([r.body_cm2 for r in minute[x]])), 3) for x in times],
                "surface_cm2": [rnd(float(np.median([r.surface_cm2 for r in minute[x]])), 3) for x in times],
            },
        }

    def summary(self, req: Request) -> Any:  # noqa: ANN401
        """The latest source, the last hour's track and DR at a glance, and the alarm state."""
        t = self.tune(req.q("volcano"))
        now = self.now()
        hour = self.store.locations(t.volcano, now - timedelta(hours=1), now + timedelta(seconds=1))
        last = hour[-1] if hour else None
        dr = self.store.dr(t.volcano, now - timedelta(minutes=30), now + timedelta(seconds=1))
        latest: dict[str, DrRow] = {}
        for r in dr:
            latest[r.station] = r
        good = [r for r in hour if not r.at_edge]
        return {
            "volcano": t.volcano,
            "enabled": t.enabled,
            "dr_enabled": t.dr.enabled,
            "latest": location_out(last) if last else None,
            "hour": {
                "windows": len(hour),
                "inside": len(good),
                "median_misfit": rnd(float(np.median([r.misfit for r in good])), 4) if good else None,
                "max_a0": rnd(max((r.a0 for r in good), default=float("nan")), 5),
            },
            "dr": [
                {
                    "station": s,
                    "time": iso(r.time),
                    "body_cm2": rnd(r.body_cm2, 3),
                    "surface_cm2": rnd(r.surface_cm2, 3),
                }
                for s, r in sorted(latest.items())
            ],
            "alarms": alarms.alarms(self.tunings(), self.store, now, t.volcano),
        }

    def calibrations(self, req: Request) -> Any:  # noqa: ANN401
        """Calibrations, newest first."""
        vol = req.q("volcano")
        if vol:
            self.tune(vol)
        return {"calibrations": [calibration_out(c, full=False) for c in self.store.calibrations(vol or None)]}

    def calibration(self, req: Request) -> Any:  # noqa: ANN401
        """One calibration with its per-event coda amplitudes."""
        return calibration_out(self.cal(req.params["id"]))

    def create_calibration(self, req: Request) -> Any:  # noqa: ANN401
        """Queue a coda-normalisation calibration of the volcano's site factors from chosen located events."""
        b = _obj(req.body)
        unknown = set(b) - {"volcano", "events", "lapse_factor", "min_lapse_s", "window_s"}
        if unknown:
            raise ApiError(400, f"unknown fields: {', '.join(sorted(unknown))}")
        t = self.tune(b.get("volcano"))
        if t.summit is None:
            raise ApiError(422, "the volcano has no location.summit in its settings")
        evs = b.get("events")
        if not isinstance(evs, list) or not all(isinstance(e, str) and 0 < len(e) <= 64 for e in evs):
            raise ApiError(400, "events must be a list of event ids")
        evs = list(dict.fromkeys(evs))
        if not (MIN_EVENTS <= len(evs) <= MAX_EVENTS):
            raise ApiError(400, f"choose {MIN_EVENTS} to {MAX_EVENTS} events")
        try:
            p = CodaParams(
                float(b.get("lapse_factor", 2.0)), float(b.get("min_lapse_s", 10.0)), float(b.get("window_s", 5.0))
            )
        except (TypeError, ValueError) as e:
            raise ApiError(400, "lapse_factor, min_lapse_s and window_s are numbers") from e
        problem = p.check()
        if problem:
            raise ApiError(400, problem)
        c = Calibration(
            id=new_id("cal"),
            volcano=t.volcano,
            events=evs,
            params=vars(p),
            status="queued",
            review="pending",
            created_by=req.caller.actor,
            created_at=self.now(),
            previous={s: t.site(s) for s in t.stations},
        )
        self.store.put_calibration(c)
        self.store.audit(req.caller.actor, "calibration.create", f"calibrations/{c.id}", f"{len(evs)} events")
        self.wake()
        return Reply(202, calibration_out(c))

    def review(self, req: Request) -> Any:  # noqa: ANN401
        """Accept or reject a finished calibration. Accepting records the decision; the factors go into the volcano's
        settings (asl.site_factors) through the events service."""
        b = _obj(req.body)
        c = self.cal(req.params["id"])
        decision = b.get("decision")
        if decision not in ("accepted", "rejected"):
            raise ApiError(400, "decision is accepted or rejected")
        note = b.get("note", "")
        if not isinstance(note, str) or len(note) > 500:
            raise ApiError(400, "note is text of at most 500 characters")
        if c.status != "done":
            raise ApiError(409, "only a finished calibration can be reviewed")
        if c.review != "pending":
            raise ApiError(409, f"already {c.review}")
        c.review, c.note = decision, note
        c.reviewed_by, c.reviewed_at = req.caller.actor, self.now()
        self.store.put_calibration(c)
        self.store.audit(req.caller.actor, f"calibration.{decision}", f"calibrations/{c.id}", note)
        return calibration_out(c)

    def alarms(self, req: Request) -> Any:  # noqa: ANN401
        """The alarms standing now (the alarm system polls this)."""
        vol = req.q("volcano")
        if vol:
            self.tune(vol)
        return {"alarms": alarms.alarms(self.tunings(), self.store, self.now(), vol or None)}
