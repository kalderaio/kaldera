"""The HTTP API of contracts/openapi/deformation.yaml: routes, the permission each needs, and the rules."""

from __future__ import annotations

import json
import re
import secrets
from collections.abc import Callable
from dataclasses import dataclass, field, replace
from datetime import datetime, timezone
from typing import Any

from .authz import Caller
from .compute import REMOVABLE, ApiError, Engine, iso, parse_time
from .fit import DAY
from .fleet import Fleet, Single
from .settings import KIND, Invalid, SettingsStore, audit, check_unique, diff, validate
from .settings import Conflict as SettingsConflict
from .store import Conflict, Event, Measurement, ModelRow, Store

EVENT_KINDS = ("antenna_change", "receiver_change", "maintenance", "earthquake", "eruption", "data_gap", "other")
READ = "deformation.solutions.read"
ANNOTATE = "deformation.annotations.update"
SURVEY = "deformation.surveys.record"
RUN = "deformation.models.run"
PREFER = "deformation.models.prefer"
SETTINGS_READ = "deformation.settings.read"
SETTINGS_UPDATE = "deformation.settings.update"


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


def _obj(b: Any) -> dict[str, Any]:  # noqa: ANN401
    return b if isinstance(b, dict) else {}


class Api:
    """Route table and handlers."""

    def __init__(self, engines: Engine | Fleet | Single, store: Store, settings: SettingsStore | None = None) -> None:
        self.fleet: Fleet | Single = Single(engines) if isinstance(engines, Engine) else engines
        self.store = store
        self.settings = settings
        self.routes: list[tuple[str, re.Pattern[str], str, Handler]] = []
        r = self.route
        r("GET", "/v1/stations", READ, self.stations)
        r("GET", "/v1/solutions", READ, self.solutions)
        r("GET", "/v1/velocities", READ, self.velocities)
        r("GET", "/v1/baselines", READ, self.baselines)
        r("GET", "/v1/baselines/{id}/series", READ, self.baseline_series)
        r("GET", "/v1/tilt/stations", READ, self.tilt_stations)
        r("GET", "/v1/tilt/series", READ, self.tilt_series)
        r("GET", "/v1/edm/lines", READ, self.edm_lines)
        r("GET", "/v1/edm/lines/{id}/measurements", READ, self.edm_measurements)
        r("POST", "/v1/edm/lines/{id}/measurements", SURVEY, self.record_measurement)
        r("DELETE", "/v1/edm/lines/{id}/measurements/{measurement}", SURVEY, self.delete_measurement)
        r("GET", "/v1/events", READ, self.events)
        r("POST", "/v1/events", ANNOTATE, self.create_event)
        r("PATCH", "/v1/events/{id}", ANNOTATE, self.patch_event)
        r("DELETE", "/v1/events/{id}", ANNOTATE, self.delete_event)
        r("GET", "/v1/models", READ, self.models)
        r("POST", "/v1/models", RUN, self.run_model)
        r("GET", "/v1/models/{id}", READ, self.get_model)
        r("PATCH", "/v1/models/{id}", RUN, self.patch_model)
        r("DELETE", "/v1/models/{id}", RUN, self.delete_model)
        r("POST", "/v1/models/{id}/prefer", PREFER, self.prefer_model)
        r("GET", "/v1/summary", READ, self.summary)
        if settings is not None:
            r("GET", "/v1/settings", SETTINGS_READ, self.settings_list)
            r("GET", "/v1/settings/export", SETTINGS_READ, self.settings_export)
            r("POST", "/v1/settings/import", SETTINGS_UPDATE, self.settings_import)
            r("GET", "/v1/settings/{scope}", SETTINGS_READ, self.settings_get)
            r("GET", "/v1/settings/{scope}/history", SETTINGS_READ, self.settings_history)
            r("PUT", "/v1/settings/{scope}", SETTINGS_UPDATE, self.settings_put)
            r("POST", "/v1/settings/{scope}/rollback", SETTINGS_UPDATE, self.settings_rollback)

    def eng(self, req: Request) -> Engine:
        """The engine of the volcano the request names (?volcano=), the first volcano by default."""
        return self.fleet.get(req.q("volcano"))

    def refresh(self) -> None:
        """Bring every engine's cache to the store's data version."""
        for e in self.fleet.all():
            e.refresh()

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
                    from urllib.parse import unquote

                    return perm, h, {k: unquote(v) for k, v in g.groupdict().items()}
                seen = True
        return "method" if seen else None

    # --- network and series ----------------------------------------------------------------------

    def stations(self, req: Request) -> Any:  # noqa: ANN401
        """The network."""
        e = self.eng(req)
        v = e.net.volcano
        now = e.now()
        out = []
        for code, first, last, state in e.station_states():
            st = e.net.station(code)
            assert st is not None
            out.append(
                {
                    "name": f"//deformation.kaldera.io/stations/{code}",
                    "code": code,
                    "role": st.role,
                    "lon": st.lon,
                    "lat": st.lat,
                    "height_m": st.height_m,
                    "receiver": st.receiver,
                    "antenna": st.antenna,
                    "first_epoch": iso(first if first is not None else now),
                    "last_epoch": iso(last) if last is not None else None,
                    "state": state,
                }
            )
        return {
            "volcano": {"id": v.id, "lon": v.lon, "lat": v.lat, "elevation_m": v.elevation_m},
            "volcanoes": self.fleet.ids(),
            "stations": out,
        }

    def _remove(self, req: Request) -> list[str]:
        parts = [p for p in (req.q("remove") or "").split(",") if p]
        bad = [p for p in parts if p not in REMOVABLE]
        if bad:
            raise ApiError(400, f"remove takes trend, seasonal and steps, not {', '.join(bad)}")
        return [k for k in REMOVABLE if k in parts]

    def solutions(self, req: Request) -> Any:  # noqa: ANN401
        """One station's series."""
        station = req.q("station")
        if not station:
            raise ApiError(400, "station is required")
        e = self.eng(req)
        ref = e.check_reference(req.q("reference"))
        w = e.parse_window(req.q("from"), req.q("to"))
        return e.solutions(station, ref, w, self._remove(req))

    def velocities(self, req: Request) -> Any:  # noqa: ANN401
        """Every station's velocity."""
        e = self.eng(req)
        seasonal = (req.q("seasonal") or "false").lower()
        if seasonal not in ("true", "false"):
            raise ApiError(400, "seasonal must be true or false")
        w = e.parse_window(req.q("from"), req.q("to"))
        if w.end - w.start < 30 * DAY:
            raise ApiError(400, "a velocity needs a window of at least 30 days")
        return e.velocities(e.check_reference(req.q("reference")), w, seasonal == "true")

    def baselines(self, req: Request) -> Any:  # noqa: ANN401
        """Every pair."""
        w = self.eng(req).parse_window(req.q("from"), req.q("to"))
        return {"from": iso(w.start), "to": iso(w.end), "baselines": self.eng(req).baselines(w)}

    def baseline_series(self, req: Request) -> Any:  # noqa: ANN401
        """One pair's series."""
        self.eng(req).parse_baseline(req.params["id"])
        w = self.eng(req).parse_window(req.q("from"), req.q("to"))
        return self.eng(req).baseline_series(req.params["id"], w)

    def tilt_stations(self, req: Request) -> Any:  # noqa: ANN401
        """The tiltmeters."""
        return {"stations": self.eng(req).tilt_stations()}

    def tilt_series(self, req: Request) -> Any:  # noqa: ANN401
        """One tiltmeter's series."""
        station = req.q("station")
        if not station:
            raise ApiError(400, "station is required")
        w = self.eng(req).parse_window(req.q("from"), req.q("to"))
        return self.eng(req).tilt(station, w)

    # --- EDM -------------------------------------------------------------------------------------

    def edm_lines(self, req: Request) -> Any:  # noqa: ANN401
        """The lines."""
        w = self.eng(req).parse_window(req.q("from"), req.q("to"))
        return {"from": iso(w.start), "to": iso(w.end), "lines": self.eng(req).edm_lines(w)}

    def edm_measurements(self, req: Request) -> Any:  # noqa: ANN401
        """A line's measurements in a window."""
        line = req.params["id"]
        all_ = self.eng(req).measurements(line)
        w = self.eng(req).parse_window(req.q("from"), req.q("to"))
        rows = [m for m in all_ if w.start <= m.measured_at.timestamp() <= w.end]
        return {"line_id": line, "measurements": [self.eng(req).measurement_out(m) for m in rows]}

    def record_measurement(self, req: Request) -> Any:  # noqa: ANN401
        """Record a slope distance."""
        e = self.eng(req)
        line = e.net.line(req.params["id"])
        if line is None:
            raise ApiError(404, f"no EDM line {req.params['id']}")
        b = _obj(req.body)
        now = e.now()
        t = parse_time(b["measured_at"]) if isinstance(b.get("measured_at"), str) else None
        if t is None:
            raise ApiError(400, "measured_at must be an RFC 3339 time")
        if t > now + 3600:
            raise ApiError(400, "measured_at cannot be in the future")
        dist = b.get("distance_m")
        if not isinstance(dist, (int, float)) or isinstance(dist, bool) or not dist > 0:
            raise ApiError(400, "distance_m must be a positive number of metres")
        sigma = b.get("sigma_mm", 3)
        if not isinstance(sigma, (int, float)) or isinstance(sigma, bool) or not 0.1 <= sigma <= 50:
            raise ApiError(400, "sigma_mm must lie within 0.1–50")

        def opt(key: str, lo: float, hi: float) -> float | None:
            v = b.get(key)
            if v is None or v == "":
                return None
            if not isinstance(v, (int, float)) or isinstance(v, bool) or not lo <= v <= hi:
                raise ApiError(400, f"{key} must lie within {lo:g}–{hi:g}")
            return float(v)

        temperature, pressure = opt("temperature_c", -20, 50), opt("pressure_hpa", 500, 1100)
        campaign = b.get("campaign")
        if campaign is not None and (not isinstance(campaign, str) or len(campaign) > 40):
            raise ApiError(400, "campaign must be text, at most 40 characters")
        notes = b.get("notes", "")
        if not isinstance(notes, str) or len(notes) > 2000:
            raise ApiError(400, "notes must be text, at most 2000 characters")
        existing = e.measurements(line.id)
        if existing and abs(float(dist) - existing[-1].distance_m) > 0.5:
            raise ApiError(
                422,
                f"distance differs from the line's last length ({existing[-1].distance_m:.3f} m) by more than 0.5 m: "
                "check the reading or the line",
            )
        minute = iso(t)[:16]
        if any(iso(m.measured_at)[:16] == minute for m in existing):
            raise ApiError(409, "the line already has a measurement at that minute")
        at = datetime.fromtimestamp(t, timezone.utc)
        m = Measurement(
            id=f"edm-{secrets.token_hex(5)}",
            line_id=line.id,
            measured_at=at,
            distance_m=float(dist),
            sigma_mm=float(sigma),
            temperature_c=temperature,
            pressure_hpa=pressure,
            campaign=(campaign or "").strip()[:40] or iso(t)[:7],
            notes=notes,
            recorded_by=req.caller.actor,
            source="manual",
        )
        self.store.put_measurement(m, req.caller.actor, req.caller.via)
        req.status = 201
        return e.measurement_out(m)

    def delete_measurement(self, req: Request) -> Any:  # noqa: ANN401
        """Delete a measurement."""
        line = req.params["id"]
        if self.eng(req).net.line(line) is None:
            raise ApiError(404, f"no EDM line {line}")
        if not self.store.delete_measurement(line, req.params["measurement"], req.caller.actor, req.caller.via):
            raise ApiError(404, "no such measurement")
        return Reply(204)

    # --- events ----------------------------------------------------------------------------------

    def event_out(self, e: Event) -> dict[str, Any]:
        """The API form of an event."""
        return {
            "name": f"//deformation.kaldera.io/events/{e.id}",
            "id": e.id,
            "volcano": e.volcano,
            "kind": e.kind,
            "at": iso(e.at),
            "stations": list(e.stations),
            "title": e.title,
            "notes": e.notes,
            "step": e.step,
            "created_by": e.created_by,
            "created_at": iso(e.created_at),
            "updated_at": iso(e.updated_at),
        }

    def events(self, req: Request) -> Any:  # noqa: ANN401
        """The volcano's events, oldest first."""
        eng = self.eng(req)
        rows = self.store.events(eng.net.volcano.id)
        if req.q("from") or req.q("to"):
            w = eng.parse_window(req.q("from"), req.q("to"))
            rows = [e for e in rows if w.start <= e.at.timestamp() <= w.end]
        st = req.q("station")
        if st:
            rows = [e for e in rows if not e.stations or st in e.stations]
        return {"events": [self.event_out(e) for e in rows]}

    def _event_patch(self, eng: Engine, b: dict[str, Any], partial: bool) -> dict[str, Any]:
        out: dict[str, Any] = {}
        now = eng.now()
        if "kind" in b or not partial:
            if b.get("kind") not in EVENT_KINDS:
                raise ApiError(400, f"kind must be one of {', '.join(EVENT_KINDS)}")
            out["kind"] = b["kind"]
        if "at" in b or not partial:
            t = parse_time(b["at"]) if isinstance(b.get("at"), str) else None
            if t is None:
                raise ApiError(400, "at must be an RFC 3339 time")
            if t > now + 3600:
                raise ApiError(400, "at cannot be in the future")
            out["at"] = datetime.fromtimestamp(t, timezone.utc)
        if "title" in b or not partial:
            title = b["title"].strip() if isinstance(b.get("title"), str) else ""
            if not title or len(title) > 120:
                raise ApiError(400, "title is required, at most 120 characters")
            out["title"] = title
        if "notes" in b:
            if not isinstance(b["notes"], str) or len(b["notes"]) > 2000:
                raise ApiError(400, "notes must be text, at most 2000 characters")
            out["notes"] = b["notes"]
        if "stations" in b:
            s = b["stations"]
            if not isinstance(s, list) or not all(isinstance(x, str) for x in s):
                raise ApiError(400, "stations must be a list of station codes")
            unknown = [x for x in s if eng.net.station(x) is None]
            if unknown:
                raise ApiError(400, f"unknown stations: {', '.join(unknown)}")
            out["stations"] = list(dict.fromkeys(s))
        if "step" in b:
            if not isinstance(b["step"], bool):
                raise ApiError(400, "step must be true or false")
            out["step"] = b["step"]
        return out

    def _save_event(self, e: Event, caller: Caller, action: str) -> None:
        try:
            self.store.put_event(e, caller.actor, action, caller.via)
        except Conflict as c:
            raise ApiError(409, str(c)) from c

    def create_event(self, req: Request) -> Any:  # noqa: ANN401
        """Record an event on the volcano."""
        eng = self.eng(req)
        v = self._event_patch(eng, _obj(req.body), partial=False)
        now = datetime.fromtimestamp(eng.now(), timezone.utc)
        e = Event(
            id=f"ev-{secrets.token_hex(5)}",
            kind=v["kind"],
            at=v["at"],
            stations=v.get("stations", []),
            title=v["title"],
            notes=v.get("notes", ""),
            step=v.get("step", False),
            created_by=req.caller.actor,
            created_at=now,
            updated_at=now,
            volcano=eng.net.volcano.id,
        )
        self._save_event(e, req.caller, "event.create")
        req.status = 201
        return self.event_out(e)

    def patch_event(self, req: Request) -> Any:  # noqa: ANN401
        """Change an event."""
        eng = self.eng(req)
        cur = self._event(eng, req.params["id"])
        v = self._event_patch(eng, _obj(req.body), partial=True)
        nxt = replace(cur, **v, updated_at=datetime.fromtimestamp(eng.now(), timezone.utc))
        self._save_event(nxt, req.caller, "event.update")
        return self.event_out(nxt)

    def delete_event(self, req: Request) -> Any:  # noqa: ANN401
        """Delete an event."""
        self._event(self.eng(req), req.params["id"])
        if not self.store.delete_event(req.params["id"], req.caller.actor, req.caller.via):
            raise ApiError(404, "no such event")
        return Reply(204)

    def _event(self, eng: Engine, event_id: str) -> Event:
        e = self.store.event(event_id)
        if e is None or e.volcano != eng.net.volcano.id:
            raise ApiError(404, "no such event")
        return e

    # --- models ----------------------------------------------------------------------------------

    def models(self, req: Request) -> Any:  # noqa: ANN401
        """The volcano's runs, newest first."""
        eng = self.eng(req)
        return {"models": [eng.model_out(m) for m in self.store.models(eng.net.volcano.id)]}

    def run_model(self, req: Request) -> Any:  # noqa: ANN401
        """Fit and keep a run."""
        m = self.eng(req).run_model(_obj(req.body), req.caller.actor)
        self.store.put_model(m, req.caller.actor, "model.run", req.caller.via)
        req.status = 201
        return self.eng(req).model_out(m)

    def get_model(self, req: Request) -> Any:  # noqa: ANN401
        """One run."""
        return self.eng(req).model_out(self._model(req))

    def _model(self, req: Request) -> ModelRow:
        m = self.store.model(req.params["id"])
        if m is None or m.volcano != self.eng(req).net.volcano.id:
            raise ApiError(404, "no such model run")
        return m

    def patch_model(self, req: Request) -> Any:  # noqa: ANN401
        """Change a run's title or notes."""
        m = self._model(req)
        b = _obj(req.body)
        title, notes = m.title, m.notes
        if "title" in b:
            if not isinstance(b["title"], str) or not b["title"].strip() or len(b["title"]) > 120:
                raise ApiError(400, "title is required, at most 120 characters")
            title = b["title"].strip()
        if "notes" in b:
            if not isinstance(b["notes"], str) or len(b["notes"]) > 2000:
                raise ApiError(400, "notes must be text, at most 2000 characters")
            notes = b["notes"]
        m = replace(m, title=title, notes=notes)
        self.store.put_model(m, req.caller.actor, "model.update", req.caller.via)
        return self.eng(req).model_out(m)

    def delete_model(self, req: Request) -> Any:  # noqa: ANN401
        """Delete a run that is not preferred."""
        self._model(req)
        try:
            ok = self.store.delete_model(req.params["id"], req.caller.actor, req.caller.via)
        except Conflict as c:
            raise ApiError(409, str(c)) from c
        if not ok:
            raise ApiError(404, "no such model run")
        return Reply(204)

    def prefer_model(self, req: Request) -> Any:  # noqa: ANN401
        """Prefer a run of the volcano."""
        self._model(req)
        m = self.store.prefer_model(req.params["id"], req.caller.actor, req.caller.via)
        if m is None:
            raise ApiError(404, "no such model run")
        return self.eng(req).model_out(m)

    # --- summary ---------------------------------------------------------------------------------

    def summary(self, req: Request) -> Any:  # noqa: ANN401
        """The state of the volcano."""
        e = self.eng(req)
        w = e.parse_window(req.q("from"), req.q("to"))
        if w.end - w.start < 30 * DAY:
            raise ApiError(400, "the summary needs a window of at least 30 days")
        return e.summary(w, e.check_reference(req.q("reference") or e.net.reference))

    # --- settings: each volcano's network ---------------------------------------------------------

    def _settings(self) -> SettingsStore:
        assert self.settings is not None
        return self.settings

    def _others(self) -> dict[str, dict[str, Any]]:
        return {k: e.doc for k, e in self._settings().current().items() if e.doc is not None}

    def settings_list(self, req: Request) -> Any:  # noqa: ANN401
        """Every volcano's current network document."""
        return {"scopes": [e.out() for _, e in sorted(self._settings().current().items())]}

    def settings_get(self, req: Request) -> Any:  # noqa: ANN401
        """One volcano's current document."""
        e = self._settings().current().get(req.params["scope"])
        if e is None:
            raise ApiError(404, "no such scope")
        return e.out()

    def settings_history(self, req: Request) -> Any:  # noqa: ANN401
        """A volcano's versions, newest first."""
        return {"versions": [e.out() for e in self._settings().history(req.params["scope"])]}

    def _write(
        self, changes: list[tuple[str, int, dict[str, Any] | None]], req: Request, note: str, action: str
    ) -> list[Any]:
        try:
            out = self._settings().write(changes, req.caller.actor, note)
        except SettingsConflict as e:
            raise ApiError(409, str(e)) from e
        for x in out:
            audit(req.caller.actor, action, x.scope, x.version, req.caller.via)
        return out

    def _checked(self, scope: str, doc: Any) -> dict[str, Any]:  # noqa: ANN401
        try:
            v = validate(scope, doc)
            check_unique(scope, v, self._others())
        except Invalid as e:
            raise ApiError(400, str(e)) from e
        return v

    def settings_put(self, req: Request) -> Any:  # noqa: ANN401
        """Write a volcano's next version: {version, doc, note}; a null doc removes the volcano."""
        b = _obj(req.body)
        scope = req.params["scope"]
        doc = None if b.get("doc") is None else self._checked(scope, b.get("doc"))
        if not isinstance(b.get("version"), int):
            raise ApiError(400, "version (the version edited, 0 for a new volcano) is required")
        return self._write([(scope, b["version"], doc)], req, str(b.get("note") or ""), "put")[0].out()

    def settings_rollback(self, req: Request) -> Any:  # noqa: ANN401
        """Write an earlier version again: {to, version}."""
        b = _obj(req.body)
        scope = req.params["scope"]
        old = next((e for e in self._settings().history(scope) if e.version == b.get("to")), None)
        if old is None or not isinstance(b.get("version"), int):
            raise ApiError(400, "to (an existing version) and version (the current one) are required")
        doc = None if old.doc is None else self._checked(scope, old.doc)
        return self._write([(scope, b["version"], doc)], req, f"rollback to version {old.version}", "rollback")[0].out()

    def settings_export(self, req: Request) -> Any:  # noqa: ANN401
        """Every document, as a file to keep or import elsewhere."""
        return {
            "kind": KIND,
            "exported_at": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
            "scopes": {k: e.doc for k, e in sorted(self._settings().current().items())},
        }

    def settings_import(self, req: Request) -> Any:  # noqa: ANN401
        """Read an export: every scope it holds becomes a new version (dry_run=true only reports the diff)."""
        b = _obj(req.body)
        if b.get("kind") != KIND:
            raise ApiError(400, f"not a {KIND} export")
        cur = self._settings().current()
        docs: dict[str, dict[str, Any]] = {}
        try:
            for k, v in (b.get("scopes") or {}).items():
                docs[k] = validate(k, v)
            merged = {**self._others(), **docs}
            for k, v in docs.items():
                check_unique(k, v, merged)
        except Invalid as e:
            raise ApiError(400, str(e)) from e
        scopes: list[dict[str, Any]] = []
        changes: list[tuple[str, int, dict[str, Any] | None]] = []
        for k, v in sorted(docs.items()):
            old = cur.get(k)
            d = diff(old.doc if old else None, v) if old else []
            status = "added" if old is None else "changed" if d else "unchanged"
            scopes.append({"scope": k, "status": status, "version": old.version if old else 0, "changes": d})
            if status != "unchanged":
                changes.append((k, old.version if old else 0, v))
        dry = req.q("dry_run") == "true"
        if changes and not dry:
            self._write(changes, req, "import", "import")
        return {"applied": bool(changes) and not dry, "scopes": scopes}


def encode(v: Any) -> bytes:  # noqa: ANN401
    """Compact JSON."""
    return json.dumps(v, separators=(",", ":"), allow_nan=False).encode()
