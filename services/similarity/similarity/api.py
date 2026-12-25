"""The HTTP API of contracts/openapi/similarity.yaml: routes, the permission each needs, and the rules."""

from __future__ import annotations

import json
import logging
import math
import re
import threading
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from typing import Any
from urllib.parse import unquote

import numpy as np

from . import alarms
from .authz import Caller
from .matcher import aligned, family_stack, iso, make_template, run_out, shifted
from .multiplets import Multiplets, ts
from .settings import Tuning
from .store import Detection, EventRow, Family, Run, Store, Template, new_id

READ = "similarity.families.read"
UPDATE = "similarity.families.update"
TEMPLATES = "similarity.templates.update"
RETRACT = "similarity.detections.retract"
BASE = "//similarity.kaldera.io/"
MAX_RUN_DAYS = 31
BINS = {"hour": 3600, "day": 86400, "week": 7 * 86400}
RETRACT_STALE = timedelta(minutes=10)
LOG = logging.getLogger("similarity.api")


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


def clean(x: float | None, digits: int = 4) -> float | None:
    """A finite number rounded, or None."""
    return None if x is None or not math.isfinite(x) else round(float(x), digits)


def parse_time(s: str | None, name: str, default: datetime) -> datetime:
    """An RFC 3339 query or body time; 400 when malformed."""
    if not s:
        return default
    try:
        return ts(s)
    except ValueError as e:
        raise ApiError(400, f"{name} must be an RFC 3339 time") from e


def _obj(b: Any) -> dict[str, Any]:  # noqa: ANN401
    if not isinstance(b, dict):
        raise ApiError(400, "the body must be a JSON object")
    return b


class Api:
    """Route table and handlers."""

    def __init__(
        self,
        store: Store,
        multiplets: Multiplets,
        tunings: Callable[[], dict[str, Tuning]],
        names: Callable[[], dict[str, str]] | None = None,
        now: Callable[[], datetime] | None = None,
        wake: Callable[[], None] | None = None,
        retract: Callable[[str], str] | None = None,
        spawn: Callable[[Callable[[], None]], None] | None = None,
    ) -> None:
        self.store = store
        self.multiplets = multiplets
        self.tunings = tunings
        self.names = names or (lambda: {})
        self.now = now or (lambda: datetime.now(timezone.utc))
        self.wake = wake or (lambda: None)
        self.retract = retract
        self.spawn = spawn or (lambda f: threading.Thread(target=f, name="retract", daemon=True).start())
        self.routes: list[tuple[str, re.Pattern[str], str, Handler]] = []
        r = self.route
        r("GET", "/v1/volcanoes", READ, self.volcanoes)
        r("GET", "/v1/summary", READ, self.summary)
        r("GET", "/v1/families", READ, self.families)
        r("GET", "/v1/families/{id}", READ, self.family)
        r("PATCH", "/v1/families/{id}", UPDATE, self.patch_family)
        r("GET", "/v1/families/{id}/waveforms", READ, self.waveforms)
        r("GET", "/v1/families/{id}/matrix", READ, self.matrix)
        r("GET", "/v1/families/{id}/rate", READ, self.rate)
        r("POST", "/v1/recluster", UPDATE, self.recluster)
        r("GET", "/v1/events/{id}", READ, self.event)
        r("GET", "/v1/templates", READ, self.templates)
        r("POST", "/v1/templates", TEMPLATES, self.create_template)
        r("GET", "/v1/templates/{id}", READ, self.template)
        r("PATCH", "/v1/templates/{id}", TEMPLATES, self.patch_template)
        r("DELETE", "/v1/templates/{id}", TEMPLATES, self.delete_template)
        r("GET", "/v1/runs", READ, self.runs)
        r("POST", "/v1/runs", TEMPLATES, self.create_run)
        r("GET", "/v1/runs/{id}", READ, self.run)
        r("POST", "/v1/runs/{id}/cancel", TEMPLATES, self.cancel_run)
        r("POST", "/v1/runs/{id}/retract", RETRACT, self.retract_run)
        r("GET", "/v1/runs/{id}/trace", READ, self.trace)
        r("GET", "/v1/detections", READ, self.detections)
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

    def tune(self, volcano: str | None, required: bool = True) -> Tuning:
        """The volcano the request names (the only one, when there is one); 400 or 404 otherwise."""
        ts_ = self.tunings()
        if not volcano:
            on = [v for v, t in ts_.items() if t.enabled] or sorted(ts_)
            if len(on) == 1 or (on and not required):
                return ts_[sorted(on)[0]]
            raise ApiError(400, "volcano is required")
        if volcano not in ts_:
            raise ApiError(404, f"unknown volcano {volcano}")
        return ts_[volcano]

    def fam(self, family_id: str) -> Family:
        """A family; 404 when unknown."""
        f = self.store.family(family_id)
        if f is None:
            raise ApiError(404, "family not found")
        return f

    def tpl(self, template_id: str) -> Template:
        """A template; 404 when unknown."""
        t = self.store.template(template_id)
        if t is None:
            raise ApiError(404, "template not found")
        return t

    @staticmethod
    def event_out(e: EventRow) -> dict[str, Any]:
        """A processed event in the API's form."""
        return {
            "id": e.id,
            "name": f"//events.kaldera.io/catalogues/main/events/{e.id}",
            "time": iso(e.time),
            "duration_s": e.duration_s,
            "type": e.type,
            "magnitude": clean(e.magnitude, 2),
            "amplitude": clean(e.amplitude, 1),
            "latitude": clean(e.latitude, 5),
            "longitude": clean(e.longitude, 5),
            "depth_km": clean(e.depth_km, 2),
        }

    def family_out(
        self, f: Family, members: list[EventRow], tune: Tuning | None, extra: bool = False
    ) -> dict[str, Any]:
        """A family with its members (sorted by time)."""
        members = sorted(members, key=lambda e: e.time)
        ids = [e.id for e in members]
        pairs = self.store.pairs_among(ids) if extra or len(ids) <= 400 else []
        mean_cc = clean(float(np.mean([p.cc for p in pairs])), 3) if pairs else None
        mags = [e.magnitude for e in members if e.magnitude is not None]
        types: dict[str, int] = {}
        for e in members:
            types[e.type] = types.get(e.type, 0) + 1
        rate = None
        if tune is not None:
            r = next((x for x in alarms.rates(self.store, tune, self.now()) if x.family == f.id), None)
            if r is not None:
                rate = {"recent": r.recent, "baseline": r.baseline, "threshold": r.threshold, "firing": r.firing}
        return {
            "name": f"{BASE}families/{f.id}",
            "id": f.id,
            "volcano": f.volcano,
            "label": f.label,
            "note": f.note,
            "master": f.master,
            "size": len(members),
            "first": iso(members[0].time) if members else None,
            "last": iso(members[-1].time) if members else None,
            "mean_cc": mean_cc,
            "magnitude": {"min": clean(min(mags), 2), "max": clean(max(mags), 2)} if mags else None,
            "types": types,
            "rate": rate,
            "created_at": iso(f.created_at),
            "updated_by": f.updated_by,
        }

    # --- volcanoes and summary -----------------------------------------------------------------

    def volcanoes(self, req: Request) -> Any:  # noqa: ANN401
        """Every volcano with its similarity settings and how much there is."""
        names = self.names()
        out = []
        for vid, t in sorted(self.tunings().items()):
            out.append(
                {
                    "id": vid,
                    "display_name": names.get(vid, vid),
                    "enabled": t.enabled,
                    "settings": t.out(),
                    "families": len(self.store.families(vid)),
                    "templates": len(self.store.templates(vid)),
                }
            )
        return {"volcanoes": out}

    def summary(self, req: Request) -> Any:  # noqa: ANN401
        """Counts for one volcano: events correlated, families, templates, runs, detections today, alarms."""
        t = self.tune(req.q("volcano"))
        now = self.now()
        evs = self.store.events(t.volcano, now - timedelta(days=t.lookback_days), now + timedelta(hours=1))
        mem = self.store.memberships(t.volcano)
        dets = self.store.detections(volcano=t.volcano, start=now - timedelta(days=1), end=now + timedelta(hours=1))
        tpls = self.store.templates(t.volcano)
        runs = self.store.runs(t.volcano, limit=50)
        return {
            "volcano": t.volcano,
            "enabled": t.enabled,
            "settings": t.out(),
            "events": len(evs),
            "in_families": sum(1 for e in evs if e.id in mem),
            "families": len(self.store.families(t.volcano)),
            "templates": len(tpls),
            "active_templates": sum(1 for x in tpls if x.active),
            "running": sum(1 for r in runs if r.status in ("queued", "running") and r.mode == "batch"),
            "detections_24h": len(dets),
            "alarms": len(alarms.alarms(self.store, self.tunings(), now, t.volcano)),
            "continuous": next((run_out(r) for r in runs if r.mode == "continuous"), None),
        }

    # --- families ------------------------------------------------------------------------------

    def families(self, req: Request) -> Any:  # noqa: ANN401
        """The volcano's families with their members in [start, end) (default the lookback window)."""
        t = self.tune(req.q("volcano"))
        now = self.now()
        end = parse_time(req.q("end"), "end", now + timedelta(hours=1))
        start = parse_time(req.q("start"), "start", end - timedelta(days=t.lookback_days))
        if end <= start:
            raise ApiError(400, "end must be after start")
        mem = self.store.memberships(t.volcano)
        evs = self.store.events_by_id(list(mem))
        by: dict[str, list[EventRow]] = {}
        for eid, fid in mem.items():
            if eid in evs:
                by.setdefault(fid, []).append(evs[eid])
        out = []
        for f in self.store.families(t.volcano):
            members = by.get(f.id, [])
            body = self.family_out(f, members, t)
            body["members"] = [
                {
                    "id": e.id,
                    "time": iso(e.time),
                    "magnitude": clean(e.magnitude, 2),
                    "amplitude": clean(e.amplitude, 1),
                    "type": e.type,
                }
                for e in sorted(members, key=lambda e: e.time)
                if start <= e.time < end
            ]
            out.append(body)
        out.sort(key=lambda f: f["last"] or "", reverse=True)
        dets = self.store.detections(volcano=t.volcano, start=start, end=end)
        singles = sum(1 for e in self.store.events(t.volcano, start, end) if e.id not in mem)
        return {
            "volcano": t.volcano,
            "start": iso(start),
            "end": iso(end),
            "families": out,
            "unclustered": singles,
            "detections": [det_out(d) for d in dets if d.family_id],
        }

    def family(self, req: Request) -> Any:  # noqa: ANN401
        """One family with every member, its CC and lag to the master, and its templates."""
        f = self.fam(req.params["id"])
        tune = self.tunings().get(f.volcano)
        ids = self.store.members(f.id)
        evs = self.store.events_by_id(ids)
        body = self.family_out(f, list(evs.values()), tune, extra=True)
        to_master = {}
        for p in self.store.pairs_among(ids):
            if f.master in (p.a, p.b):
                other = p.b if p.a == f.master else p.a
                to_master[other] = p.cc
        wins = self.store.windows(ids)
        body["members"] = [
            {
                **self.event_out(e),
                "cc_to_master": 1.0 if e.id == f.master else clean(to_master.get(e.id), 3),
                "stations": sorted(wins.get(e.id, {})),
            }
            for e in sorted(evs.values(), key=lambda e: e.time)
        ]
        body["templates"] = [tpl_out(x, False) for x in self.store.templates(f.volcano) if x.family_id == f.id]
        if f.merged_into or f.ended_at:
            body["merged_into"] = f.merged_into
            body["ended_at"] = iso(f.ended_at) if f.ended_at else None
        return body

    def patch_family(self, req: Request) -> Any:  # noqa: ANN401
        """Label or annotate a family."""
        f = self.fam(req.params["id"])
        b = _obj(req.body)
        unknown = set(b) - {"label", "note"}
        if unknown:
            raise ApiError(400, f"unknown fields: {', '.join(sorted(unknown))}")
        label, note = b.get("label"), b.get("note")
        if label is not None and (not isinstance(label, str) or len(label) > 80):
            raise ApiError(400, "label is text of at most 80 characters")
        if note is not None and (not isinstance(note, str) or len(note) > 2000):
            raise ApiError(400, "note is text of at most 2000 characters")
        out = self.store.patch_family(f.id, label, note, req.caller.actor)
        self.store.audit(req.caller.actor, "family.update", f"families/{f.id}", json.dumps(b)[:500])
        members = list(self.store.events_by_id(self.store.members(f.id)).values())
        return self.family_out(out, members, self.tunings().get(f.volcano))

    def waveforms(self, req: Request) -> Any:  # noqa: ANN401
        """The members' windows aligned on the master, per station, with the stack; normalised to unit peak."""
        f = self.fam(req.params["id"])
        master, per = aligned(self.store, f.id)
        if master is None:
            raise ApiError(404, "the family has no members")
        tune = self.tunings().get(f.volcano)
        evs = self.store.events_by_id(self.store.members(f.id))
        to_master = {
            p.a if p.b == master else p.b: p for p in self.store.pairs_among(list(evs)) if master in (p.a, p.b)
        }
        limit = int(req.q("limit") or 200)
        stations = []
        wins = self.store.windows([master]).get(master, {})
        for st, members in sorted(per.items()):
            rate = wins[st].rate
            rows = []
            for eid, shift, x in sorted(members, key=lambda m: evs[m[0]].time if m[0] in evs else datetime.min)[
                -limit:
            ]:
                y = shifted(x, shift)
                peak = float(np.max(np.abs(y))) or 1.0
                p = to_master.get(eid)
                rows.append(
                    {
                        "event": eid,
                        "time": iso(evs[eid].time) if eid in evs else None,
                        "shift_s": round(shift / rate, 4),
                        "cc": 1.0 if eid == master else (clean(p.station_cc.get(st), 3) if p else None),
                        "peak": clean(peak, 1),
                        "samples": [round(float(v), 3) for v in y / peak],
                    }
                )
            stk = family_stack(members)
            sp = float(np.max(np.abs(stk))) if len(stk) else 1.0
            stations.append(
                {
                    "station": st,
                    "sid": wins[st].sid,
                    "rate": rate,
                    "members": rows,
                    "stack": [round(float(v), 3) for v in (stk / (sp or 1.0))],
                }
            )
        return {
            "family": f.id,
            "master": master,
            "pre_s": tune.pre_s if tune else 0.0,
            "phase": tune.phase if tune else "P",
            "band_hz": list(tune.band_hz) if tune else None,
            "stations": stations,
        }

    def matrix(self, req: Request) -> Any:  # noqa: ANN401
        """The network CC between every two members (null below the storage floor), members in time order."""
        f = self.fam(req.params["id"])
        evs = sorted(self.store.events_by_id(self.store.members(f.id)).values(), key=lambda e: e.time)
        ids = [e.id for e in evs]
        idx = {e: i for i, e in enumerate(ids)}
        m: list[list[float | None]] = [[None] * len(ids) for _ in ids]
        for i in range(len(ids)):
            m[i][i] = 1.0
        for p in self.store.pairs_among(ids):
            i, j = idx[p.a], idx[p.b]
            m[i][j] = m[j][i] = round(p.cc, 3)
        tune = self.tunings().get(f.volcano)
        return {
            "family": f.id,
            "events": [{"id": e.id, "time": iso(e.time), "magnitude": clean(e.magnitude, 2)} for e in evs],
            "matrix": m,
            "threshold": tune.cc_threshold if tune else None,
            "floor": 0.5,
        }

    def rate(self, req: Request) -> Any:  # noqa: ANN401
        """The family's events per bin (members and detections) and each event's amplitude, over [start, end)."""
        f = self.fam(req.params["id"])
        tune = self.tunings().get(f.volcano)
        evs = list(self.store.events_by_id(self.store.members(f.id)).values())
        now = self.now()
        first = min((e.time for e in evs), default=now - timedelta(days=7))
        end = parse_time(req.q("end"), "end", now)
        start = parse_time(req.q("start"), "start", min(first, end - timedelta(days=1)))
        if end <= start:
            raise ApiError(400, "end must be after start")
        span = (end - start).total_seconds()
        bin_name = req.q("bin") or ("hour" if span <= 3 * 86400 else "day" if span <= 120 * 86400 else "week")
        if bin_name not in BINS:
            raise ApiError(400, "bin is hour, day or week")
        step = BINS[bin_name]
        n = min(math.ceil(span / step), 5000)
        counts = [0] * n
        dcounts = [0] * n
        points = []
        ids = {e.id for e in evs}
        for e in evs:
            if start <= e.time < end:
                counts[min(int((e.time - start).total_seconds() // step), n - 1)] += 1
                points.append(
                    {
                        "t": iso(e.time),
                        "kind": "member",
                        "amplitude": clean(e.amplitude, 1),
                        "magnitude": clean(e.magnitude, 2),
                        "event": e.id,
                    }
                )
        ref = next((e.amplitude for e in evs if e.id == f.master), None)
        dets = [
            d
            for d in self.store.detections(volcano=f.volcano, start=start, end=end)
            if d.family_id == f.id and not (d.event_id and d.event_id in ids)
        ]
        for d in alarms.new_detections([e.time for e in evs], dets):
            dcounts[min(int((d.time - start).total_seconds() // step), n - 1)] += 1
            amp = d.amplitude_ratio * ref if d.amplitude_ratio and ref else None
            points.append(
                {
                    "t": iso(d.time),
                    "kind": "detection",
                    "amplitude": clean(amp, 1),
                    "magnitude": None,
                    "event": d.event_id,
                    "cc": d.cc,
                }
            )
        points.sort(key=lambda p: str(p["t"]))
        return {
            "family": f.id,
            "start": iso(start),
            "end": iso(end),
            "bin": bin_name,
            "bin_s": step,
            "counts": counts,
            "detections": dcounts,
            "points": points,
            "alarm": None
            if tune is None
            else {"window_h": tune.alarm.window_h, "factor": tune.alarm.factor, "min_events": tune.alarm.min_events},
            "stations": list(tune.stations) if tune else [],
        }

    def recluster(self, req: Request) -> Any:  # noqa: ANN401
        """Rebuild the volcano's families from the stored pairs at its current threshold."""
        b = _obj(req.body) if req.body else {}
        t = self.tune(b.get("volcano") or req.q("volcano"))
        with self.multiplets.lock(t.volcano):
            fams = self.multiplets.recluster(t)
        self.store.audit(req.caller.actor, "families.recluster", f"volcanoes/{t.volcano}", f"cc >= {t.cc_threshold}")
        return {"volcano": t.volcano, "families": len(fams), "cc_threshold": t.cc_threshold}

    def event(self, req: Request) -> Any:  # noqa: ANN401
        """One event as the service sees it: its family and its best-correlated events."""
        e = self.store.event(req.params["id"])
        if e is None:
            raise ApiError(404, "event not processed")
        fam = self.store.memberships(e.volcano).get(e.id)
        pairs = sorted(self.store.pairs_of(e.id), key=lambda p: -p.cc)[:20]
        others = self.store.events_by_id([p.b if p.a == e.id else p.a for p in pairs])
        return {
            **self.event_out(e),
            "volcano": e.volcano,
            "family": fam,
            "stations": sorted(self.store.windows([e.id]).get(e.id, {})),
            "similar": [
                {
                    "event": (o := p.b if p.a == e.id else p.a),
                    "time": iso(others[o].time) if o in others else None,
                    "cc": p.cc,
                    "stations": p.stations,
                }
                for p in pairs
            ],
        }

    # --- templates -----------------------------------------------------------------------------

    def templates(self, req: Request) -> Any:  # noqa: ANN401
        """The volcano's templates (every volcano's without one)."""
        v = req.q("volcano")
        if v:
            self.tune(v)
        return {"templates": [tpl_out(t, False) for t in self.store.templates(v or None)]}

    def template(self, req: Request) -> Any:  # noqa: ANN401
        """One template with its waveforms."""
        return tpl_out(self.tpl(req.params["id"]), True)

    def create_template(self, req: Request) -> Any:  # noqa: ANN401
        """A template from a family's stack or from one event."""
        b = _obj(req.body)
        unknown = set(b) - {"volcano", "family_id", "event_id", "name"}
        if unknown:
            raise ApiError(400, f"unknown fields: {', '.join(sorted(unknown))}")
        fid, eid = b.get("family_id"), b.get("event_id")
        if bool(fid) == bool(eid):
            raise ApiError(400, "give family_id or event_id")
        if fid:
            f = self.fam(str(fid))
            volcano = f.volcano
        else:
            ev = self.store.event(str(eid))
            if ev is None:
                raise ApiError(404, "event not processed")
            volcano = ev.volcano
        if b.get("volcano") and b["volcano"] != volcano:
            raise ApiError(400, f"the source belongs to {volcano}")
        name = str(b.get("name") or "").strip() or (f"family {fid}" if fid else f"event {str(eid)[:8]}")
        if len(name) > 80:
            raise ApiError(400, "name is at most 80 characters")
        tune = self.tune(volcano)
        try:
            t = make_template(self.store, tune, name, req.caller.actor, family_id=fid, event_id=eid)
        except ValueError as e:
            raise ApiError(409, str(e)) from e
        self.store.put_template(t)
        self.store.audit(req.caller.actor, "template.create", f"templates/{t.id}", name)
        self.wake()
        req.status = 201
        return tpl_out(t, False)

    def patch_template(self, req: Request) -> Any:  # noqa: ANN401
        """Rename, activate or deactivate a template."""
        t = self.tpl(req.params["id"])
        b = _obj(req.body)
        unknown = set(b) - {"name", "active"}
        if unknown:
            raise ApiError(400, f"unknown fields: {', '.join(sorted(unknown))}")
        name, active = b.get("name"), b.get("active")
        if name is not None and (not isinstance(name, str) or not name.strip() or len(name) > 80):
            raise ApiError(400, "name is text of 1 to 80 characters")
        if active is not None and not isinstance(active, bool):
            raise ApiError(400, "active is true or false")
        tune = self.tunings().get(t.volcano)
        if active and tune is not None and t.signature != tune.signature:
            raise ApiError(409, "the template was made with other window settings; make a new one")
        out = self.store.update_template(t.id, name.strip() if name else None, active)
        self.store.audit(req.caller.actor, "template.update", f"templates/{t.id}", json.dumps(b)[:200])
        self.wake()
        return tpl_out(out, False)

    def delete_template(self, req: Request) -> Any:  # noqa: ANN401
        """Remove a template; its detections stay."""
        t = self.tpl(req.params["id"])
        self.store.delete_template(t.id)
        self.store.audit(req.caller.actor, "template.delete", f"templates/{t.id}", t.name)
        return Reply(204)

    # --- runs and detections -------------------------------------------------------------------

    def runs(self, req: Request) -> Any:  # noqa: ANN401
        """The volcano's runs, newest first."""
        v = req.q("volcano")
        if v:
            self.tune(v)
        return {"runs": [run_out(r) for r in self.store.runs(v or None)]}

    def create_run(self, req: Request) -> Any:  # noqa: ANN401
        """Queue a batch run of templates over a range (at most 31 days, ending by now)."""
        b = _obj(req.body)
        unknown = set(b) - {"volcano", "templates", "start", "end", "post"}
        if unknown:
            raise ApiError(400, f"unknown fields: {', '.join(sorted(unknown))}")
        ids = b.get("templates")
        if not isinstance(ids, list) or not ids or len(ids) > 20 or not all(isinstance(x, str) for x in ids):
            raise ApiError(400, "templates is a list of 1 to 20 template ids")
        tpls = [self.tpl(i) for i in dict.fromkeys(ids)]
        volcano = tpls[0].volcano
        if any(t.volcano != volcano for t in tpls) or (b.get("volcano") and b["volcano"] != volcano):
            raise ApiError(400, "every template must belong to the run's volcano")
        tune = self.tune(volcano)
        stale = [t.id for t in tpls if t.signature != tune.signature]
        if stale:
            raise ApiError(409, f"made with other window settings: {', '.join(stale)}")
        now = self.now()
        start = parse_time(b.get("start"), "start", now)
        end = parse_time(b.get("end"), "end", now)
        if end <= start:
            raise ApiError(400, "end must be after start")
        if end > now + timedelta(minutes=1):
            raise ApiError(400, "end cannot be in the future; active templates scan new data continuously")
        if end - start > timedelta(days=MAX_RUN_DAYS):
            raise ApiError(400, f"a run covers at most {MAX_RUN_DAYS} days")
        post = b.get("post", True)
        if not isinstance(post, bool):
            raise ApiError(400, "post is true or false")
        r = Run(
            new_id("run"), volcano, "batch", [t.id for t in tpls], start, end, post, "queued", req.caller.actor, now
        )
        self.store.put_run(r)
        self.store.audit(req.caller.actor, "run.create", f"runs/{r.id}", f"{iso(start)}..{iso(end)}")
        self.wake()
        req.status = 202
        return run_out(r)

    def run(self, req: Request) -> Any:  # noqa: ANN401
        """One run with its detections."""
        r = self.store.run(req.params["id"])
        if r is None:
            raise ApiError(404, "run not found")
        body = run_out(r)
        body["detections"] = [det_out(d) for d in self.store.detections(run_id=r.id, limit=5000)]
        return body

    def cancel_run(self, req: Request) -> Any:  # noqa: ANN401
        """Stop a queued or running batch run; what it found stays."""
        r = self.store.run(req.params["id"])
        if r is None:
            raise ApiError(404, "run not found")
        if r.mode != "batch":
            raise ApiError(409, "the continuous run follows the active templates; deactivate them instead")
        if r.status not in ("queued", "running"):
            raise ApiError(409, f"the run is {r.status}")
        out = self.store.update_run(r.id, status="cancelled", finished_at=self.now())
        self.store.audit(req.caller.actor, "run.cancel", f"runs/{r.id}")
        return run_out(out)

    def retract_run(self, req: Request) -> Any:  # noqa: ANN401
        """Remove a finished batch run's posted events that are still the service's own; recorded on the run."""
        r = self.store.run(req.params["id"])
        if r is None:
            raise ApiError(404, "run not found")
        if self.retract is None:
            raise ApiError(503, "the catalogue is not connected")
        if r.mode != "batch":
            raise ApiError(409, "only a batch run's detections can be retracted")
        if r.status in ("queued", "running"):
            raise ApiError(409, "cancel the run first")
        b = _obj(req.body) if req.body else {}
        unknown = set(b) - {"below_cc"}
        if unknown:
            raise ApiError(400, f"unknown fields: {', '.join(sorted(unknown))}")
        below = b.get("below_cc")
        if below is not None and (isinstance(below, bool) or not isinstance(below, (int, float)) or not 0 < below <= 1):
            raise ApiError(400, "below_cc is a correlation in (0, 1]")
        now = self.now()
        prev = r.stats.get("retraction")
        if isinstance(prev, dict) and prev.get("status") == "running" and ts(str(prev["at"])) > now - RETRACT_STALE:
            raise ApiError(409, "a retraction of this run is already running")
        mine = self.store.detections(run_id=r.id, limit=100_000)
        others = {
            d.event_id
            for d in self.store.detections(
                volcano=r.volcano, start=r.start - timedelta(hours=1), end=r.end + timedelta(hours=1), limit=1_000_000
            )
            if d.run_id != r.id and d.event_id
        }
        todo = [d for d in mine if d.outcome == "created" and d.event_id and (below is None or d.cc < below)]
        rec: dict[str, Any] = {
            "status": "running",
            "at": iso(now),
            "by": req.caller.actor,
            "below_cc": below,
            "candidates": len(todo),
            "removed": 0,
            "gone": 0,
            "reviewed": 0,
            "shared": sum(1 for d in todo if d.event_id in others),
            "failed": 0,
            "finished_at": None,
        }
        todo = [d for d in todo if d.event_id not in others]
        out = self.store.update_run(r.id, stats={**r.stats, "retraction": rec})
        self.store.audit(req.caller.actor, "run.retract", f"runs/{r.id}", f"{len(todo)} events, below_cc {below}")
        self.spawn(lambda: self._retract(r.id, todo, rec))
        req.status = 202
        return run_out(out)

    def _retract(self, run_id: str, todo: list[Detection], rec: dict[str, Any]) -> None:
        retract = self.retract
        assert retract is not None

        def save() -> None:
            cur = self.store.run(run_id)
            if cur is not None:
                self.store.update_run(run_id, stats={**cur.stats, "retraction": dict(rec)})

        for i, d in enumerate(todo, 1):
            try:
                what = retract(str(d.event_id))
            except Exception:
                LOG.exception("retract failed", extra={"run": run_id, "event": d.event_id})
                what = "failed"
            rec[what] = rec.get(what, 0) + 1
            if what == "removed":
                self.store.set_outcome(d.id, d.event_id, "retracted")
            if i % 25 == 0:
                save()
        rec["status"] = "done"
        rec["finished_at"] = iso(self.now())
        save()
        detail = ", ".join(f"{k} {rec[k]}" for k in ("removed", "gone", "reviewed", "shared", "failed"))
        self.store.audit(str(rec["by"]), "run.retracted", f"runs/{run_id}", detail)

    def trace(self, req: Request) -> Any:  # noqa: ANN401
        """A run's stacked correlation for one template over [start, end), at most max_points maxima."""
        r = self.store.run(req.params["id"])
        if r is None:
            raise ApiError(404, "run not found")
        tid = req.q("template") or (r.templates[0] if r.templates else "")
        start = parse_time(req.q("start"), "start", r.start)
        end = parse_time(req.q("end"), "end", r.cursor or r.end)
        if end <= start:
            raise ApiError(400, "end must be after start")
        try:
            maxp = int(req.q("max_points") or 2000)
        except ValueError as e:
            raise ApiError(400, "max_points is a number") from e
        maxp = max(16, min(maxp, 20000))
        parts = self.store.traces(r.id, tid, start, end)
        times: list[float] = []
        vals: list[float] = []
        thr: list[float] = []
        for p in parts:
            t0 = p.start.timestamp()
            for i, v in enumerate(p.values):
                t = t0 + i * p.step_s
                if start.timestamp() <= t < end.timestamp():
                    times.append(t)
                    vals.append(float(v))
                    thr.append(p.threshold)
        k = max(1, math.ceil(len(vals) / maxp))
        out_t, out_v, out_thr = [], [], []
        for i in range(0, len(vals), k):
            chunk = [v for v in vals[i : i + k] if math.isfinite(v)]
            out_t.append(iso(datetime.fromtimestamp(times[i], timezone.utc)))
            out_v.append(round(max(chunk), 3) if chunk else None)
            out_thr.append(round(thr[i], 3) if math.isfinite(thr[i]) else None)
        return {
            "run": r.id,
            "template": tid,
            "start": iso(start),
            "end": iso(end),
            "t": out_t,
            "cc": out_v,
            "threshold": out_thr,
        }

    def detections(self, req: Request) -> Any:  # noqa: ANN401
        """Detections over [start, end) (default the last day), for one volcano or template."""
        v = req.q("volcano")
        if v:
            self.tune(v)
        now = self.now()
        end = parse_time(req.q("end"), "end", now + timedelta(minutes=1))
        start = parse_time(req.q("start"), "start", end - timedelta(days=1))
        dets = self.store.detections(volcano=v or None, template_id=req.q("template") or None, start=start, end=end)
        return {"detections": [det_out(d) for d in dets]}

    def alarms(self, req: Request) -> Any:  # noqa: ANN401
        """Family-rate alarms standing now, and the recorded onsets and ends."""
        v = req.q("volcano") or None
        if v:
            self.tune(v)
        return {
            "alarms": alarms.alarms(self.store, self.tunings(), self.now(), v),
            "history": alarms.history_out(self.store, v),
        }


def tpl_out(t: Template, samples: bool) -> dict[str, Any]:
    """A template in the API's form."""
    return {
        "name": f"{BASE}templates/{t.id}",
        "id": t.id,
        "volcano": t.volcano,
        "label": t.name,
        "source": t.source,
        "family_id": t.family_id,
        "event_id": t.event_id,
        "active": t.active,
        "ref_time": iso(t.ref_time),
        "duration_s": t.duration_s,
        "rate": t.rate,
        "signature": t.signature,
        "channels": [
            {
                "station": c.station,
                "sid": c.sid,
                "offset_s": round(c.offset_s, 4),
                **({"samples": [round(float(v), 4) for v in c.samples]} if samples else {}),
            }
            for c in t.channels
        ],
        "created_by": t.created_by,
        "created_at": iso(t.created_at),
        "updated_at": iso(t.updated_at),
    }


def det_out(d: Detection) -> dict[str, Any]:
    """A detection in the API's form."""
    return {
        "name": f"{BASE}detections/{d.id}",
        "id": d.id,
        "run": d.run_id,
        "template": d.template_id,
        "volcano": d.volcano,
        "family_id": d.family_id,
        "time": iso(d.time),
        "cc": d.cc,
        "threshold": d.threshold,
        "mad": d.mad,
        "stations": d.stations,
        "station_cc": d.station_cc,
        "amplitude_ratio": d.amplitude_ratio,
        "magnitude_offset": clean(math.log10(d.amplitude_ratio), 2) if d.amplitude_ratio else None,
        "event_id": d.event_id,
        "outcome": d.outcome,
    }
