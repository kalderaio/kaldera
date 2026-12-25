"""The HTTP API of contracts/openapi/momenttensor.yaml: routes, the permission each needs on the event's
catalogue, and the rules."""

from __future__ import annotations

import re
from collections.abc import Callable
from datetime import datetime, timezone
from typing import Any

from kaldera import PlatformError
from kaldera.service.authz import Denied
from kaldera.service.http import ApiError, Request, Routes

from .invert import KINDS
from .runner import rfc3339
from .settings import Tuning
from .store import Fit, Run, Store, new_id

READ = "momenttensor.runs.read"
CREATE = "momenttensor.runs.create"
MAX_BAND_HZ = 4.0
_STATION = re.compile(r"^[A-Z0-9]{1,8}\.[A-Z0-9]{1,8}$")


def fit_out(f: Fit) -> dict[str, Any]:
    """A fit in the API form."""
    return {
        "sid": f.sid,
        "component": f.component,
        "start": rfc3339(f.start),
        "sample_rate": f.sample_rate,
        "observed": f.observed,
        "synthetic": f.synthetic,
        "variance_reduction": f.variance_reduction,
        "time_shift_s": f.time_shift_s,
    }


def run_out(r: Run, fits: list[Fit] | None = None) -> dict[str, Any]:
    """A run in the API form (with its fits when given)."""
    out: dict[str, Any] = {
        "id": r.id,
        "event_id": r.event_id,
        "catalogue": r.catalogue,
        "volcano": r.volcano,
        "origin_id": r.origin_id,
        "status": r.status,
        "error": r.error,
        "automatic": r.automatic,
        "created_by": r.created_by,
        "created_at": rfc3339(r.created_at),
        "updated_at": rfc3339(r.updated_at or r.created_at),
        "options": r.options,
        "moment_tensor_id": r.moment_tensor_id,
        "moment_tensor": r.result,
    }
    if r.benchmark:
        out["benchmark"] = r.benchmark
    if fits is not None:
        out["fits"] = [fit_out(f) for f in fits]
    return out


def options(b: dict[str, Any]) -> dict[str, Any]:
    """The run options of a request body; 400 when malformed."""
    out: dict[str, Any] = {}
    kind = b.get("inversion_type")
    if kind is not None:
        if kind not in KINDS:
            raise ApiError(400, f"inversion_type is one of {', '.join(KINDS)}")
        out["inversion_type"] = kind
    band = b.get("band_hz")
    if band is not None:
        ok = (
            isinstance(band, list)
            and len(band) == 2
            and all(isinstance(x, (int, float)) and not isinstance(x, bool) for x in band)
            and 0 < band[0] < band[1] <= MAX_BAND_HZ
        )
        if not ok:
            raise ApiError(400, f"band_hz is [low, high] in Hz with 0 < low < high <= {MAX_BAND_HZ:g}")
        out["band_hz"] = [float(band[0]), float(band[1])]
    stations = b.get("stations")
    if stations is not None:
        if (
            not isinstance(stations, list)
            or len(stations) > 50
            or not all(isinstance(s, str) and _STATION.match(s) for s in stations)
        ):
            raise ApiError(400, "stations is a list of at most 50 NET.STA codes")
        out["stations"] = list(dict.fromkeys(stations))
    model = b.get("model")
    if model is not None:
        if not isinstance(model, str) or len(model) > 40:
            raise ApiError(400, "model is a velocity model's name")
        out["model"] = model
    return out


def catalogue(catalogue_id: str) -> str:
    """A catalogue's resource name."""
    return f"//events.openkaldera.org/catalogues/{catalogue_id or 'main'}"


class Api(Routes):
    """Route table and handlers."""

    service = "momenttensor"
    authorizes = False  # What a run needs depends on its event's catalogue.

    def __init__(
        self,
        store: Store,
        events: Callable[[str], dict[str, Any]],
        tunings: Callable[[], dict[str, Tuning]],
        wake: Callable[[], None] | None = None,
        now: Callable[[], datetime] | None = None,
    ) -> None:
        super().__init__()
        self.store = store
        self.events = events
        self.tunings = tunings
        self.wake = wake or (lambda: None)
        self.now = now or (lambda: datetime.now(timezone.utc))
        r = self.route
        r("POST", "/v1/runs", CREATE, self.create_run)
        r("GET", "/v1/runs", READ, self.runs)
        r("GET", "/v1/runs/{id}", READ, self.run)

    def event(self, event_id: str) -> dict[str, Any]:
        """The event as the service sees it; 404 when unknown."""
        if not event_id or len(event_id) > 64:
            raise ApiError(400, "event_id is required")
        try:
            return self.events(event_id)
        except PlatformError as e:
            if e.status == 404:
                raise ApiError(404, "event not found") from e
            raise ApiError(502, "the events service did not answer") from e
        except OSError as e:
            raise ApiError(502, "the events service did not answer") from e

    def create_run(self, req: Request) -> Any:  # noqa: ANN401
        """Queue an inversion of the event's preferred origin."""
        b = req.body
        if not isinstance(b, dict):
            raise ApiError(400, "the body must be a JSON object")
        unknown = set(b) - {"event_id", "inversion_type", "band_hz", "stations", "model"}
        if unknown:
            raise ApiError(400, f"unknown fields: {', '.join(sorted(unknown))}")
        event_id = b.get("event_id")
        if not isinstance(event_id, str):
            raise ApiError(400, "event_id is required")
        opts = options(b)
        ev = self.event(event_id)
        cat = str(ev.get("catalogue") or "main")
        caller = req.auth(CREATE, catalogue(cat))
        origin = ev.get("origin")
        if not origin:
            raise ApiError(409, "the event has no preferred origin to invert")
        volcano = str(ev.get("volcano") or "")
        tune = self.tunings().get(volcano)
        if tune is None or not tune.models:
            raise ApiError(409, f"volcano {volcano or '-'} has no velocity model for moment tensors")
        if "model" in opts:
            try:
                tune.velocity_model(opts["model"])
            except ValueError as e:
                raise ApiError(400, str(e)) from e
        now = self.now()
        r = Run(
            new_id(),
            ev["id"],
            cat,
            volcano,
            caller.actor,
            now,
            opts,
            origin_id=str(origin.get("id") or ""),
            updated_at=now,
        )
        self.store.put_run(r)
        self.wake()
        req.status = 202
        return run_out(r)

    def runs(self, req: Request) -> Any:  # noqa: ANN401
        """An event's runs (or the newest the caller may read), newest first."""
        event_id = req.q("event_id")
        if event_id:
            ev = self.event(event_id)
            req.auth(READ, catalogue(str(ev.get("catalogue") or "main")))
            return {"runs": [run_out(r) for r in self.store.runs(event_id)]}
        out, allowed = [], {}
        for r in self.store.runs(None, 200):
            if r.catalogue not in allowed:
                try:
                    req.auth(READ, catalogue(r.catalogue))
                    allowed[r.catalogue] = True
                except Denied as d:
                    if d.status != 403:
                        raise
                    allowed[r.catalogue] = False
            if allowed[r.catalogue]:
                out.append(run_out(r))
        if not allowed:
            req.auth(READ, catalogue("main"))
        return {"runs": out}

    def run(self, req: Request) -> Any:  # noqa: ANN401
        """One run with its fits."""
        r = self.store.run(req.params["id"])
        if r is None:
            req.auth(READ, catalogue("main"))
            raise ApiError(404, "run not found")
        req.auth(READ, catalogue(r.catalogue))
        return run_out(r, self.store.fits(r.id))
