"""The HTTP API of contracts/openapi/forecast.yaml: routes, the permission each needs, and the rules."""

from __future__ import annotations

import json
import math
import re
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta, timezone
from typing import Any, Protocol
from urllib.parse import unquote

import numpy as np

from .authz import Caller
from .dvv import decode, lags
from .forecasts import Options, run
from .inputs import KINDS, Series, rfc, ts
from .noise import NoiseJob, combined
from .settings import Noise
from .store import FitRow, Recompute, Store, new_id

READ = "forecast.data.read"
FITS = "forecast.fits.update"
SETTINGS = "forecast.settings.update"
BASE = "//forecast.kaldera.io/"
MAX_SPAN_DAYS = 366
MAX_BINS = 5000
METHODS = ("linear", "mle")
_STATION = re.compile(r"^[A-Z0-9]{1,8}\.[A-Z0-9-]{1,8}$")
_CODE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$")
_VOLCANO = re.compile(r"^[a-z0-9][a-z0-9-]{0,62}$")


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


class Inputs(Protocol):
    """Reads an input series."""

    def fetch(self, volcano: str, inp: dict[str, Any], start: datetime, end: datetime) -> Series:
        """One input over [start, end)."""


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


def _obj(b: Any) -> dict[str, Any]:  # noqa: ANN401
    if not isinstance(b, dict):
        raise ApiError(400, "the body must be a JSON object")
    return b


def _time(v: Any, name: str) -> datetime | None:  # noqa: ANN401
    if v is None or v == "":
        return None
    if not isinstance(v, str):
        raise ApiError(400, f"{name} must be an RFC 3339 time")
    try:
        return ts(v)
    except ValueError as e:
        raise ApiError(400, f"{name} must be an RFC 3339 time") from e


def _day(v: str | None, name: str, default: date) -> date:
    if not v:
        return default
    try:
        return ts(v).date() if "T" in v else date.fromisoformat(v)
    except ValueError as e:
        raise ApiError(400, f"{name} must be a date or an RFC 3339 time") from e


def _num(b: dict[str, Any], key: str, lo: float, hi: float, default: float | None) -> float | None:
    v = b.get(key, default)
    if v is None:
        return None
    if isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v) or not lo <= v <= hi:
        raise ApiError(400, f"{key} must be a number from {lo:g} to {hi:g}")
    return float(v)


class Api:
    """Route table and handlers."""

    def __init__(
        self,
        store: Store,
        inputs: Inputs,
        noise: Callable[[], dict[str, Noise]],
        job: NoiseJob | None = None,
        names: Callable[[], dict[str, str]] | None = None,
        now: Callable[[], datetime] | None = None,
        wake: Callable[[], None] | None = None,
    ) -> None:
        self.store = store
        self.inputs = inputs
        self.noise = noise
        self.job = job
        self.names = names or (lambda: {})
        self.now = now or (lambda: datetime.now(timezone.utc))
        self.wake = wake or (lambda: None)
        self.routes: list[tuple[str, re.Pattern[str], str, Handler]] = []
        r = self.route
        r("GET", "/v1/volcanoes", READ, self.volcanoes)
        r("GET", "/v1/inputs", READ, self.input_kinds)
        r("POST", "/v1/ffm/preview", READ, self.preview)
        r("GET", "/v1/ffm/fits", READ, self.fits)
        r("POST", "/v1/ffm/fits", FITS, self.create_fit)
        r("GET", "/v1/ffm/fits/{id}", READ, self.fit)
        r("DELETE", "/v1/ffm/fits/{id}", FITS, self.delete_fit)
        r("GET", "/v1/dvv/pairs", READ, self.pairs)
        r("GET", "/v1/dvv/series", READ, self.series)
        r("GET", "/v1/dvv/ccf", READ, self.ccf)
        r("POST", "/v1/dvv/recompute", SETTINGS, self.recompute)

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

    def tune(self, volcano: str | None) -> Noise:
        """The volcano the request names; 400 or 404 otherwise."""
        if not volcano:
            raise ApiError(400, "volcano is required")
        t = self.noise().get(volcano)
        if t is None:
            raise ApiError(404, f"unknown volcano {volcano}")
        return t

    # --- volcanoes ------------------------------------------------------------------------------

    def volcanoes(self, req: Request) -> Any:  # noqa: ANN401
        """Every volcano with its noise settings, the state of its pairs and how many fits it has."""
        names = self.names()
        out = []
        for vid, t in sorted(self.noise().items()):
            last = self.job.last.get(vid) if self.job else None
            out.append(
                {
                    "id": vid,
                    "display_name": names.get(vid, vid),
                    "noise": t.out(),
                    "pairs": [self.pair_out(t, p) for p in t.pairs],
                    "fits": len(self.store.fits(vid, 1000)),
                    "last_pass": None
                    if last is None
                    else {"days": last.days, "empty": last.empty, "seconds": round(last.seconds, 2)},
                }
            )
        return {"volcanoes": out}

    def pair_out(self, t: Noise, pair: str) -> dict[str, Any]:
        """A pair's coverage and latest value."""
        days = sorted(self.store.ccf_days(t.volcano, pair, t.signature))
        today = self.now().date()
        rows = self.store.dvv(t.volcano, pair, today - timedelta(days=3650), today)
        latest = rows[-1] if rows else None
        return {
            "pair": pair,
            "kind": "auto" if "-" not in pair else "cross",
            "days": len(days),
            "first_day": days[0].isoformat() if days else None,
            "last_day": days[-1].isoformat() if days else None,
            "latest": None
            if latest is None
            else {"day": latest.day.isoformat(), "dvv": latest.dvv, "cc": latest.cc, "err": latest.err},
        }

    def input_kinds(self, req: Request) -> Any:  # noqa: ANN401
        """The series a failure forecast can be fitted to."""
        return {"kinds": [{"kind": k} | v for k, v in KINDS.items()], "methods": list(METHODS)}

    # --- failure forecasts ----------------------------------------------------------------------

    def _options(self, b: dict[str, Any]) -> tuple[str, dict[str, Any], Options, dict[str, Any]]:
        volcano = b.get("volcano")
        if not isinstance(volcano, str) or not _VOLCANO.match(volcano):
            raise ApiError(400, "volcano is required")
        if volcano not in self.noise():
            raise ApiError(404, f"unknown volcano {volcano}")
        inp = b.get("input")
        if not isinstance(inp, dict) or inp.get("kind") not in KINDS:
            raise ApiError(400, f"input.kind must be one of {', '.join(KINDS)}")
        kind = str(inp["kind"])
        clean: dict[str, Any] = {"kind": kind}
        st = inp.get("station")
        need = KINDS[kind]["station"]
        if need == "required" and (not isinstance(st, str) or not _STATION.match(st)):
            raise ApiError(400, f"{kind} needs input.station as NET.STA")
        if need == "none" and st:
            raise ApiError(400, f"{kind} takes no station")
        if st:
            if not isinstance(st, str) or not (_STATION.match(st) or _CODE.match(st)):
                raise ApiError(400, "input.station is not a station code")
            clean["station"] = st
        types = inp.get("types") or []
        if types:
            if kind != "event_rate" or not isinstance(types, list) or len(types) > 20:
                raise ApiError(400, "input.types belongs to event_rate, at most 20 codes")
            if not all(isinstance(x, str) and _CODE.match(x) for x in types):
                raise ApiError(400, "input.types are event type codes")
            clean["types"] = types
        now = self.now()
        end = _time(b.get("end"), "end") or now
        start = _time(b.get("start"), "start") or end - timedelta(days=30)
        if end > now + timedelta(minutes=5):
            raise ApiError(400, "end cannot be in the future")
        if not start < end or end - start > timedelta(days=MAX_SPAN_DAYS):
            raise ApiError(400, f"start must be before end, at most {MAX_SPAN_DAYS} days")
        bin_h = _num(b, "bin_h", 0.25, 48, 24.0 if kind == "tilt_rate" else 6.0)
        assert bin_h is not None
        if (end - start).total_seconds() / 3600 / bin_h > MAX_BINS:
            raise ApiError(400, f"at most {MAX_BINS} bins; use a longer bin")
        methods = b.get("methods") or ["linear", "mle"]
        if not isinstance(methods, list) or not methods or any(m not in METHODS for m in methods):
            raise ApiError(400, "methods are linear and mle")
        p = _num(b, "p", 0.5, 2.0, None)
        fit_start = _time(b.get("fit_start"), "fit_start")
        if fit_start is not None and not start <= fit_start < end:
            raise ApiError(400, "fit_start must be within [start, end)")
        observed = _time(b.get("observed_tf"), "observed_tf")
        if observed is not None and observed <= start:
            raise ApiError(400, "observed_tf must be after start")
        o = Options(start, end, bin_h, tuple(dict.fromkeys(methods)), p, fit_start, observed)
        params = {
            "start": rfc(start),
            "end": rfc(end),
            "bin_h": bin_h,
            "methods": list(o.methods),
            "p": p,
            "fit_start": None if fit_start is None else rfc(fit_start),
            "observed_tf": None if observed is None else rfc(observed),
        }
        return volcano, clean, o, params

    def _compute(self, b: dict[str, Any]) -> tuple[str, dict[str, Any], dict[str, Any], dict[str, Any]]:
        volcano, inp, o, params = self._options(b)
        try:
            s = self.inputs.fetch(volcano, inp, o.start, o.end)
        except (OSError, LookupError, ValueError) as e:
            raise ApiError(502, f"the {inp['kind']} series could not be read: {e}") from e
        return volcano, inp, params, run(str(inp["kind"]), s, o)

    def preview(self, req: Request) -> Any:  # noqa: ANN401
        """A forecast computed and returned, not stored."""
        volcano, inp, params, result = self._compute(_obj(req.body))
        return {"volcano": volcano, "input": inp, "params": params, "result": result}

    @staticmethod
    def fit_out(f: FitRow, full: bool) -> dict[str, Any]:
        """A stored fit; the summary leaves out the series."""
        res = f.result
        if not full:
            res = {k: res.get(k) for k in ("label", "fits", "warnings", "unit", "observed_tf")}
            res["skill"] = {
                m: {k: v for k, v in (s or {}).items() if k != "hindcasts"}
                for m, s in (f.result.get("skill") or {}).items()
            }
        return {
            "name": BASE + "fits/" + f.id,
            "id": f.id,
            "volcano": f.volcano,
            "label": f.label,
            "input": f.input,
            "params": f.params,
            "result": res,
            "note": f.note,
            "created_by": f.created_by,
            "created_at": rfc(f.created_at),
        }

    def fits(self, req: Request) -> Any:  # noqa: ANN401
        """The stored fits, newest first (of one volcano when named)."""
        v = req.q("volcano")
        return {"fits": [self.fit_out(f, False) for f in self.store.fits(v or None, 200)]}

    def create_fit(self, req: Request) -> Any:  # noqa: ANN401
        """Compute a forecast and keep it, with a label and a note."""
        b = _obj(req.body)
        label = b.get("label") or ""
        note = b.get("note") or ""
        if not isinstance(label, str) or not label.strip() or len(label) > 120:
            raise ApiError(400, "label is required, at most 120 characters")
        if not isinstance(note, str) or len(note) > 2000:
            raise ApiError(400, "note is at most 2000 characters")
        volcano, inp, params, result = self._compute(b)
        f = FitRow(new_id("ff"), volcano, label.strip(), inp, params, result, note, req.caller.actor, self.now())
        self.store.add_fit(f)
        req.status = 201
        return self.fit_out(f, True)

    def fit(self, req: Request) -> Any:  # noqa: ANN401
        """One fit with its series and hindcasts."""
        f = self.store.fit(req.params["id"])
        if f is None:
            raise ApiError(404, "fit not found")
        return self.fit_out(f, True)

    def delete_fit(self, req: Request) -> Any:  # noqa: ANN401
        """Remove a fit."""
        if not self.store.delete_fit(req.params["id"]):
            raise ApiError(404, "fit not found")
        return Reply(204)

    # --- dv/v -----------------------------------------------------------------------------------

    def _range(self, req: Request, t: Noise) -> tuple[date, date]:
        today = self.now().date()
        end = _day(req.q("end"), "end", today)
        start = _day(req.q("start"), "start", end - timedelta(days=max(t.lookback_days, 30)))
        if start > end or (end - start).days > 3660:
            raise ApiError(400, "start must not be after end, at most ten years")
        return start, end

    def _pair(self, req: Request, t: Noise) -> str | None:
        pair = req.q("pair")
        if pair and pair not in t.pairs:
            raise ApiError(404, f"{pair} is not one of the volcano's pairs")
        return pair or None

    def pairs(self, req: Request) -> Any:  # noqa: ANN401
        """The volcano's pairs with their coverage and latest value."""
        t = self.tune(req.q("volcano"))
        return {"volcano": t.volcano, "noise": t.out(), "pairs": [self.pair_out(t, p) for p in t.pairs]}

    def series(self, req: Request) -> Any:  # noqa: ANN401
        """dv/v (percent), coherence and error by day: one pair, or every pair combined (weighted by 1/err²), with
        each pair's own series."""
        t = self.tune(req.q("volcano"))
        pair = self._pair(req, t)
        start, end = self._range(req, t)
        rows = self.store.dvv(t.volcano, pair, start, end)
        by: dict[str, list[Any]] = {}
        for r in rows:
            by.setdefault(r.pair, []).append(r)
        comb = combined(rows)
        noon = timedelta(hours=12)

        def at(d: date) -> str:
            return rfc(datetime(d.year, d.month, d.day, tzinfo=timezone.utc) + noon)

        return {
            "volcano": t.volcano,
            "pair": pair,
            "stack_days": t.stack_days,
            "t": [at(c["day"]) for c in comb],
            "dvv": [round(c["dvv"], 5) for c in comb],
            "cc": [round(c["cc"], 4) for c in comb],
            "err": [round(c["err"], 5) for c in comb],
            "pairs": [
                {
                    "pair": p,
                    "t": [at(r.day) for r in rs],
                    "dvv": [r.dvv for r in rs],
                    "cc": [r.cc for r in rs],
                    "err": [r.err for r in rs],
                }
                for p, rs in sorted(by.items())
            ],
        }

    def ccf(self, req: Request) -> Any:  # noqa: ANN401
        """A pair's daily correlations as a matrix (days × lags, at most 600 lags), each day scaled to its peak."""
        t = self.tune(req.q("volcano"))
        pair = self._pair(req, t)
        if pair is None:
            raise ApiError(400, "pair is required")
        start, end = self._range(req, t)
        rows = self.store.ccfs(t.volcano, pair, t.signature, start, end)
        lg = lags(t.params)
        step = max(1, math.ceil(len(lg) / 600))
        days: list[str] = []
        windows: list[int] = []
        matrix: list[list[float] | None] = []
        for c in rows:
            days.append(c.day.isoformat())
            windows.append(c.windows)
            if not c.windows:
                matrix.append(None)
                continue
            x = decode(c.data)[::step]
            peak = float(np.max(np.abs(x))) or 1.0
            matrix.append([round(float(v) / peak, 3) for v in x])
        return {
            "volcano": t.volcano,
            "pair": pair,
            "lags_s": [round(float(v), 3) for v in lg[::step]],
            "coda_s": list(t.coda_s),
            "days": days,
            "windows": windows,
            "matrix": matrix,
        }

    def recompute(self, req: Request) -> Any:  # noqa: ANN401
        """Make a volcano's correlations again from a day (default the lookback start); the job does it next pass."""
        b = _obj(req.body)
        t = self.tune(b.get("volcano"))
        today = self.now().date()
        raw = b.get("from")
        if raw is not None and not isinstance(raw, str):
            raise ApiError(400, "from must be a date")
        from_day = _day(raw, "from", today - timedelta(days=t.lookback_days))
        if from_day > today:
            raise ApiError(400, "from cannot be in the future")
        self.store.request_recompute(Recompute(t.volcano, from_day, req.caller.actor, self.now()))
        self.wake()
        req.status = 202
        return {"volcano": t.volcano, "from": from_day.isoformat(), "requested_by": req.caller.actor}
