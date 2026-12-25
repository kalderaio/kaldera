"""The derived products: series in a reference frame, outliers, trajectory fits, velocities, baselines, tilt, EDM
lines, the summary and Mogi runs. Results are cached per data version, so any change reaches all of them at once."""

from __future__ import annotations

import math
import secrets
import threading
from collections import OrderedDict
from collections.abc import Callable, Hashable
from dataclasses import dataclass
from datetime import date, datetime, timezone
from typing import Any, TypeVar

import numpy as np
from numpy.typing import NDArray

from . import __version__
from .fit import (
    DAY,
    MIN_FIT_DAYS,
    ComponentFit,
    Parts,
    fit_component,
    remove_model,
    robust_outliers,
)
from .geodesy import EN, ecef_to_geodetic, enu_rotation, from_local
from .geodesy import azimuth as az_of
from .geodesy import distance as dist_of
from .geodesy import radial_tangential as rt_of
from .mogi import Observation, fit_mogi
from .network import EdmPoint, Network
from .store import Event, Measurement, ModelRow, Solution, Store

GLOBAL = "IGS20"
DOMAIN = "//deformation.kaldera.io/"
REMOVABLE = ("trend", "seasonal", "steps")
MAX_WINDOW_DAYS = 1100
RAPID_DAYS = 13
Array = NDArray[np.float64]
T = TypeVar("T")


class ApiError(Exception):
    """An answer other than 200: the status and the message clients see."""

    def __init__(self, status: int, message: str) -> None:
        super().__init__(message)
        self.status = status
        self.message = message


def iso(t: float | datetime) -> str:
    """RFC 3339 UTC with milliseconds, as the platform writes times."""
    if isinstance(t, datetime):
        t = t.timestamp()
    return datetime.fromtimestamp(t, timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.") + f"{round(t * 1000) % 1000:03d}Z"


def parse_time(s: str) -> float | None:
    """Seconds since 1970 from an RFC 3339 time, or None."""
    try:
        d = datetime.fromisoformat(s.strip().replace("Z", "+00:00").replace("z", "+00:00"))
    except ValueError:
        return None
    if d.tzinfo is None:
        return None
    return d.timestamp()


def r2(v: float) -> float:
    """Two decimals."""
    return round(float(v), 2)


@dataclass
class Window:
    """A time window, seconds since 1970."""

    start: float
    end: float

    @property
    def key(self) -> tuple[int, int]:
        """The daily epochs (at noon) it holds, as day numbers: windows with the same key select the same days."""
        return math.ceil((self.start - DAY / 2) / DAY), math.floor((self.end - DAY / 2) / DAY)

    @property
    def days(self) -> int:
        """Its length in whole days, at least one."""
        return max(1, round((self.end - self.start) / DAY))


@dataclass
class Series:
    """Daily positions of one station in a frame, with quality."""

    t: Array
    e: Array
    n: Array
    u: Array
    se: Array
    sn: Array
    su: Array
    product: list[str]
    fix_rate: Array
    rms_mm: Array
    satellites: NDArray[np.int64]
    epochs: NDArray[np.int64]

    def take(self, idx: NDArray[np.int64] | NDArray[np.bool_]) -> Series:
        """The epochs selected."""
        ii = np.arange(len(self.t))[idx]
        return Series(
            self.t[ii],
            self.e[ii],
            self.n[ii],
            self.u[ii],
            self.se[ii],
            self.sn[ii],
            self.su[ii],
            [self.product[i] for i in ii],
            self.fix_rate[ii],
            self.rms_mm[ii],
            self.satellites[ii],
            self.epochs[ii],
        )

    def window(self, w: Window) -> Series:
        """The epochs in the window."""
        return self.take((self.t >= w.start) & (self.t <= w.end))


def _empty() -> Series:
    z = np.zeros(0)
    zi = np.zeros(0, dtype=np.int64)
    return Series(z, z, z, z, z, z, z, [], z, z, zi, zi)


def noon_of(day: date) -> float:
    """12:00 UTC of a day, seconds since 1970."""
    return datetime(day.year, day.month, day.day, 12, tzinfo=timezone.utc).timestamp()


class Engine:
    """Derived products over the store, for one network."""

    def __init__(
        self, net: Network, store: Store, now: Callable[[], float] | None = None, cache_size: int = 512
    ) -> None:
        self.net = net
        self.store = store
        self.now = now or (lambda: datetime.now(timezone.utc).timestamp())
        self._cache: OrderedDict[Hashable, Any] = OrderedDict()
        self._lock = threading.Lock()
        self._size = cache_size
        self._version = -1

    # --- cache -----------------------------------------------------------------------------------

    def refresh(self) -> int:
        """Read the data version; a new one empties the cache."""
        v = self.store.version()
        with self._lock:
            if v != self._version:
                self._cache.clear()
                self._version = v
        return v

    def invalidate(self) -> None:
        """Forget every cached product (the network changed)."""
        with self._lock:
            self._cache.clear()

    def cached(self, key: Hashable, make: Callable[[], T]) -> T:
        """The value for key in the current version, made once."""
        with self._lock:
            if key in self._cache:
                self._cache.move_to_end(key)
                return self._cache[key]  # type: ignore[no-any-return]
        value = make()
        with self._lock:
            self._cache[key] = value
            while len(self._cache) > self._size:
                self._cache.popitem(last=False)
        return value

    # --- inputs ----------------------------------------------------------------------------------

    def parse_window(self, start: str | None, end: str | None) -> Window:
        """The window from query values; 400 when invalid or longer than the history allows."""
        now = self.now()
        to = parse_time(end) if end else now
        frm = parse_time(start) if start else (to - 90 * DAY if to is not None else None)
        if to is None or frm is None:
            raise ApiError(400, "from and to must be RFC 3339 dates")
        if frm >= to:
            raise ApiError(400, "from must be before to")
        if to - frm > (MAX_WINDOW_DAYS + 5) * DAY:
            raise ApiError(400, f"the window may span at most {MAX_WINDOW_DAYS} days")
        return Window(frm, to)

    def check_reference(self, ref: str | None) -> str:
        """The reference (default the network's); 400 for an unknown one."""
        r = ref or self.net.reference
        if r != GLOBAL and self.net.station(r) is None:
            raise ApiError(400, f"unknown reference {r}: {GLOBAL} or a station code")
        return r

    def global_series(self, code: str) -> Series:
        """A station's stored solutions as arrays (global frame)."""

        def make() -> Series:
            rows = self.store.solutions(code)
            if not rows:
                return _empty()

            def f(k: str) -> Array:
                return np.array([getattr(r, k) for r in rows], dtype=float)

            return Series(
                np.array([noon_of(r.day) for r in rows]),
                f("e"),
                f("n"),
                f("u"),
                f("se"),
                f("sn"),
                f("su"),
                [r.product for r in rows],
                f("fix_rate"),
                f("rms_mm"),
                np.array([r.satellites for r in rows], dtype=np.int64),
                np.array([r.epochs for r in rows], dtype=np.int64),
            )

        return self.cached(("global", code), make)

    def series(self, code: str, reference: str) -> Series:
        """A station's positions relative to a reference station (common epochs, sigmas combined), or global."""
        if reference == GLOBAL:
            return self.global_series(code)

        def make() -> Series:
            s = self.global_series(code)
            if code == reference:
                z = np.zeros(len(s.t))
                eps = np.full(len(s.t), 0.01)
                return Series(s.t, z, z, z, eps, eps, eps, s.product, s.fix_rate, s.rms_mm, s.satellites, s.epochs)
            r = self.global_series(reference)
            common, ia, ib = np.intersect1d(s.t, r.t, return_indices=True)
            a, b = s.take(ia), r.take(ib)
            product = ["rapid" if "rapid" in (p, q) else "final" for p, q in zip(a.product, b.product, strict=False)]
            return Series(
                common,
                a.e - b.e,
                a.n - b.n,
                a.u - b.u,
                np.hypot(a.se, b.se),
                np.hypot(a.sn, b.sn),
                np.hypot(a.su, b.su),
                product,
                a.fix_rate,
                a.rms_mm,
                a.satellites,
                a.epochs,
            )

        return self.cached(("rel", code, reference), make)

    def events(self) -> list[Event]:
        """The volcano's events, oldest first (cached per version)."""
        return self.cached(("events",), lambda: self.store.events(self.net.volcano.id))

    def steps_for(self, codes: list[str]) -> list[tuple[float, str]]:
        """Times and ids of the step events that concern any of the stations (or every station)."""
        return [
            (e.at.timestamp(), e.id)
            for e in self.events()
            if e.step and (not e.stations or set(e.stations) & set(codes))
        ]

    def summit_local(self, code: str) -> EN:
        """A station's position east and north of the summit."""
        st = self.net.station(code)
        assert st is not None
        return self.net.local(st.lon, st.lat)

    def processing(self) -> dict[str, Any]:
        """Provenance of the newest solution of the network."""
        latest = self.cached(("latest",), self.store.latest_solutions)
        if not latest:
            return {
                "engine": "PRIDE PPP-AR",
                "engine_version": "",
                "mode": "static",
                "session_hours": 24,
                "products": {"orbits": "", "clocks": "", "biases": "", "source": ""},
                "reference_frame": GLOBAL,
                "processed_at": iso(self.now()),
                "simulated": False,
            }
        s = max(latest.values(), key=lambda x: (x.day, x.processed_at))
        return self._processing(s)

    def _processing(self, s: Solution) -> dict[str, Any]:
        p = s.products
        return {
            "engine": s.engine,
            "engine_version": s.engine_version,
            "mode": "static",
            "session_hours": 24,
            "products": {
                "orbits": p.get("orbits", s.product),
                "clocks": p.get("clocks", s.product),
                "biases": p.get("biases", f"{s.product} (OSB)"),
                "source": p.get("source", ""),
            },
            "reference_frame": GLOBAL,
            "processed_at": iso(s.processed_at),
            "simulated": s.source == "simulation",
        }

    # --- outliers and fits -----------------------------------------------------------------------

    @staticmethod
    def outliers(s: Series) -> NDArray[np.bool_]:
        """Epochs flagged in any component."""
        if len(s.t) == 0:
            return np.zeros(0, dtype=bool)
        return robust_outliers(s.t, s.e) | robust_outliers(s.t, s.n) | robust_outliers(s.t, s.u)

    def _fits(
        self, code: str, reference: str, w: Window, seasonal: bool
    ) -> tuple[Series, NDArray[np.bool_], list[tuple[float, str]], list[ComponentFit | None]]:
        def make() -> tuple[Series, NDArray[np.bool_], list[tuple[float, str]], list[ComponentFit | None]]:
            s = self.series(code, reference).window(w)
            out = self.outliers(s)
            keep = ~out
            steps = self.steps_for([code] if reference == GLOBAL else [code, reference])
            at = [x for x, _ in steps]
            fits = [
                fit_component(s.t, y, sig, seasonal, at, keep) if len(s.t) >= 10 else None
                for y, sig in ((s.e, s.se), (s.n, s.sn), (s.u, s.su))
            ]
            return s, out, steps, fits

        return self.cached(("fits", code, reference, w.key, seasonal), make)

    @staticmethod
    def _steps_out(fits: list[ComponentFit | None], steps: list[tuple[float, str]]) -> list[dict[str, Any]]:
        fe, fn, fu = fits
        if fe is None:
            return []
        out = []
        for k, st in enumerate(fe.steps):
            ev = next((i for a, i in steps if a == st.at), "")
            out.append(
                {
                    "event_id": ev,
                    "at": iso(st.at),
                    "e": r2(st.size),
                    "n": r2(fn.steps[k].size) if fn and k < len(fn.steps) else 0.0,
                    "u": r2(fu.steps[k].size) if fu and k < len(fu.steps) else 0.0,
                }
            )
        return out

    # --- products --------------------------------------------------------------------------------

    def solutions(self, code: str, reference: str, w: Window, remove: list[str]) -> dict[str, Any]:
        """One station's daily positions, quality and fitted trajectory over a window."""
        st = self.net.station(code)
        if st is None:
            raise ApiError(404, f"no station {code}")
        s, out, steps, fits = self._fits(code, reference, w, True)
        keep = ~out
        rm = {k: k in remove for k in REMOVABLE}
        cols: list[tuple[list[float], list[float]]] = []
        for y, fit in zip((s.e, s.n, s.u), fits, strict=False):
            base = float(y[keep][0]) if keep.any() else 0.0
            shown = remove_model(s.t, y, fit, rm["trend"], rm["seasonal"], rm["steps"]) - base
            fitted = (
                remove_model(s.t, fit.at(s.t), fit, rm["trend"], rm["seasonal"], rm["steps"]) - base
                if fit is not None
                else np.zeros(0)
            )
            cols.append(([r2(v) for v in shown], [r2(v) for v in fitted]))
        rows = self.store.solutions(code) if len(s.t) else []
        newest = next((r for r in reversed(rows) if noon_of(r.day) <= w.end), None)
        return {
            "name": f"{DOMAIN}stations/{code}",
            "station": code,
            "reference": reference,
            "sampling": "daily",
            "processing": self._processing(newest) if newest else self.processing(),
            "removed": [k for k in REMOVABLE if rm[k]],
            "fitted_e": cols[0][1],
            "fitted_n": cols[1][1],
            "fitted_u": cols[2][1],
            "steps": self._steps_out(fits, steps),
            "t": [iso(x) for x in s.t],
            "e": cols[0][0],
            "n": cols[1][0],
            "u": cols[2][0],
            "se": [r2(v) for v in s.se],
            "sn": [r2(v) for v in s.sn],
            "su": [r2(v) for v in s.su],
            "outlier": [bool(o) for o in out],
            "product": s.product,
            "fix_rate": [r2(v) for v in s.fix_rate],
            "rms_mm": [round(float(v), 1) for v in s.rms_mm],
            "satellites": [int(v) for v in s.satellites],
            "epochs": [int(v) for v in s.epochs],
        }

    def velocity(self, code: str, reference: str, w: Window, seasonal: bool) -> dict[str, Any] | str:
        """A station's velocity over the window, or why there is none (too_few_epochs, no_data)."""
        s, out, steps, fits = self._fits(code, reference, w, seasonal)
        if len(s.t) == 0:
            return "no_data"
        if len(s.t) < MIN_FIT_DAYS * 0.6 or s.t[-1] - s.t[0] < (MIN_FIT_DAYS - 1) * DAY:
            return "too_few_epochs"
        fe, fn, fu = fits
        if fe is None or fn is None or fu is None:
            return "too_few_epochs"
        keep = ~out
        re_ = (s.e - fe.at(s.t))[keep]
        rn_ = (s.n - fn.at(s.t))[keep]
        corr = float(np.corrcoef(re_, rn_)[0, 1]) if len(re_) >= 3 and np.std(re_) > 0 and np.std(rn_) > 0 else 0.0
        radial, tangential = rt_of(fe.rate, fn.rate, self.summit_local(code), EN(0, 0))
        return {
            "name": f"{DOMAIN}stations/{code}",
            "station": code,
            "ve": r2(fe.rate),
            "vn": r2(fn.rate),
            "vu": r2(fu.rate),
            "se": r2(fe.rate_sigma),
            "sn": r2(fn.rate_sigma),
            "su": r2(fu.rate_sigma),
            "corr_en": r2(corr),
            "radial": r2(radial),
            "tangential": r2(tangential),
            "n_epochs": len(s.t),
            "coverage": min(1.0, r2(len(s.t) / w.days)),
            "wrms_e": r2(fe.wrms),
            "wrms_n": r2(fn.wrms),
            "wrms_u": r2(fu.wrms),
            "steps": self._steps_out(fits, steps),
        }

    def velocities(self, reference: str, w: Window, seasonal: bool, only: list[str] | None = None) -> dict[str, Any]:
        """Every station's velocity over the window."""
        out: dict[str, Any] = {
            "processing": self.processing(),
            "from": iso(w.start),
            "to": iso(w.end),
            "reference": reference,
            "seasonal": seasonal,
            "velocities": [],
            "skipped": [],
        }
        for code in self.net.codes:
            if only is not None and code not in only:
                continue
            if code == reference:
                out["skipped"].append({"station": code, "reason": "reference_station"})
                continue
            v = self.velocity(code, reference, w, seasonal)
            if isinstance(v, str):
                out["skipped"].append({"station": code, "reason": v})
            else:
                out["velocities"].append(v)
        return out

    # --- baselines -------------------------------------------------------------------------------

    def _position(self, code: str) -> NDArray[np.float64]:
        """East, north (of the summit) and up, m: from the stored reference coordinates when there are any."""
        ref = self.store.reference(code)
        if ref is not None:
            o = self.net.volcano
            from .geodesy import geodetic_to_ecef

            origin = geodetic_to_ecef(o.lon, o.lat, 0.0)
            enu: NDArray[np.float64] = enu_rotation(o.lon, o.lat) @ (np.array(ref) - origin)
            return enu
        p = self.summit_local(code)
        st = self.net.station(code)
        assert st is not None
        return np.array([p.e, p.n, st.height_m])

    def parse_baseline(self, bid: str) -> tuple[str, str]:
        """The two stations of a baseline id, in network order; 404 otherwise."""
        a, _, b = bid.partition("-")
        codes = self.net.codes
        if not a or not b or a == b or a not in codes or b not in codes or codes.index(a) > codes.index(b):
            raise ApiError(404, f"no baseline {bid}")
        return a, b

    def _baseline_raw(self, a: str, b: str, w: Window) -> tuple[Array, Array, Array, float]:
        def make() -> tuple[Array, Array, Array, float]:
            sa, sb = self.global_series(a).window(w), self.global_series(b).window(w)
            pa, pb = self._position(a), self._position(b)
            d0 = pb - pa
            length0 = float(np.linalg.norm(d0))
            u = d0 / length0
            common, ia, ib = np.intersect1d(sa.t, sb.t, return_indices=True)
            de = d0[0] + (sb.e[ib] - sa.e[ia]) / 1000
            dn = d0[1] + (sb.n[ib] - sa.n[ia]) / 1000
            du = d0[2] + (sb.u[ib] - sa.u[ia]) / 1000
            length = np.sqrt(de**2 + dn**2 + du**2)
            sig = np.sqrt(
                (sa.se[ia] ** 2 + sb.se[ib] ** 2) * u[0] ** 2
                + (sa.sn[ia] ** 2 + sb.sn[ib] ** 2) * u[1] ** 2
                + (sa.su[ia] ** 2 + sb.su[ib] ** 2) * u[2] ** 2
            )
            first = float(length[0]) if len(length) else length0
            return common, np.round((length - first) * 1e5) / 100, np.round(sig * 100) / 100, first

        return self.cached(("bl", a, b, w.key), make)

    def baseline_series(self, bid: str, w: Window) -> dict[str, Any]:
        """One baseline's length change through the window."""
        a, b = self.parse_baseline(bid)
        t, dl, sdl, length = self._baseline_raw(a, b, w)
        return {
            "name": f"{DOMAIN}baselines/{bid}",
            "id": bid,
            "a": a,
            "b": b,
            "length_m": round(length, 3),
            "t": [iso(x) for x in t],
            "dl": [float(v) for v in dl],
            "sdl": [float(v) for v in sdl],
        }

    def baselines(self, w: Window) -> list[dict[str, Any]]:
        """Every station pair's length, rate and change over the window."""

        def make() -> list[dict[str, Any]]:
            out = []
            codes = self.net.codes
            for i, a in enumerate(codes):
                for b in codes[i + 1 :]:
                    t, dl, sdl, length = self._baseline_raw(a, b, w)
                    if len(t) < 10:
                        continue
                    keep = ~robust_outliers(t, dl)
                    fit = fit_component(t, dl, sdl, False, [x for x, _ in self.steps_for([a, b])], keep)
                    if fit is None:
                        continue
                    trend = fit.at(np.array([t[0], t[-1]]), Parts(offset=False, seasonal=False, steps=False))
                    bid = f"{a}-{b}"
                    out.append(
                        {
                            "name": f"{DOMAIN}baselines/{bid}",
                            "id": bid,
                            "a": a,
                            "b": b,
                            "length_m": round(length, 3),
                            "rate": r2(fit.rate),
                            "rate_sigma": r2(fit.rate_sigma),
                            "change_mm": r2(trend[1] - trend[0]),
                            "n_epochs": len(t),
                        }
                    )
            return out

        return self.cached(("baselines", w.key), make)

    # --- tilt ------------------------------------------------------------------------------------

    def _tilt_corrected(self, code: str) -> tuple[Array, Array, Array, Array, float] | None:
        """t, x, y, temperature after the temperature effect and the instrument offsets are removed, and the
        fitted coefficient (µrad/°C, the length of the X and Y coefficients)."""

        def make() -> tuple[Array, Array, Array, Array, float] | None:
            rows = self.store.tilt(code)
            if not rows:
                return None
            t = np.array([noon_of(r.day) for r in rows])
            x = np.array([r.x for r in rows])
            y = np.array([r.y for r in rows])
            temp = np.array([r.temperature if r.temperature is not None else np.nan for r in rows])
            kx = ky = 0.0
            has_t = np.isfinite(temp)
            if has_t.sum() >= 30:
                # High-pass every series (a 31-day running median) so the slow deformation does not leak into the
                # coefficient; day-to-day temperature changes then explain day-to-day tilt changes.
                tt = t[has_t]

                def hp(v: Array) -> Array:
                    return v - _running_median(tt, v, 15.0)

                th = hp(temp[has_t])
                den = float(np.sum(th * th))
                if den > 0:
                    kx = float(np.sum(hp(x[has_t]) * th) / den)
                    ky = float(np.sum(hp(y[has_t]) * th) / den)
                tmean = float(np.nanmean(temp))
                corr = np.where(has_t, temp - tmean, 0.0)
                x = x - kx * corr
                y = y - ky * corr
            # Re-levelling: offsets at the station's step events; the instrument's offset: the first week's level.
            for at, _ in self.steps_for([code]):
                before, after = (t < at) & (t >= at - 7 * DAY), (t >= at) & (t < at + 7 * DAY)
                if before.any() and after.any():
                    x = np.where(t >= at, x - (np.median(x[after]) - np.median(x[before])), x)
                    y = np.where(t >= at, y - (np.median(y[after]) - np.median(y[before])), y)
            first = t < t[0] + 7 * DAY
            x = x - np.median(x[first])
            y = y - np.median(y[first])
            return t, x, y, temp, float(np.hypot(kx, ky))

        return self.cached(("tilt", code), make)

    def tilt_stations(self) -> list[dict[str, Any]]:
        """The tiltmeters with a daily product."""
        out = []
        for c in self.net.tilt:
            at = self.summit_local(c.station)
            corr = self._tilt_corrected(c.station)
            out.append(
                {
                    "name": f"{DOMAIN}stations/{c.station}",
                    "station": c.station,
                    "azimuth_x_deg": c.azimuth_x_deg,
                    "radial_azimuth_deg": round(az_of(EN(0, 0), at), 1),
                    "distance_m": round(dist_of(EN(0, 0), at)),
                    "temperature_coefficient": round(corr[4], 3) if corr else 0.0,
                    "live": c.live,
                }
            )
        return out

    def tilt(self, code: str, w: Window) -> dict[str, Any]:
        """One tiltmeter's daily tilt over the window."""
        cfg = next((c for c in self.net.tilt if c.station == code), None)
        if cfg is None:
            raise ApiError(404, f"no tilt product for {code}")
        corr = self._tilt_corrected(code)
        if corr is None:
            t = x = y = temp = np.zeros(0)
        else:
            t, x, y, temp, _ = corr
            sel = (t >= w.start) & (t <= w.end)
            t, x, y, temp = t[sel], x[sel], y[sel], temp[sel]
        ax = math.radians(cfg.azimuth_x_deg)
        east = x * math.sin(ax) + y * math.cos(ax)
        north = x * math.cos(ax) - y * math.sin(ax)
        at = self.summit_local(code)
        rt = [rt_of(float(a), float(b), at, EN(0, 0)) for a, b in zip(east, north, strict=False)]
        radial = np.array([v[0] for v in rt])
        fit = fit_component(t, radial, np.full(len(t), 0.15), False, []) if len(t) >= 10 else None
        return {
            "name": f"{DOMAIN}stations/{code}",
            "station": code,
            "t": [iso(v) for v in t],
            "x": [r3(v) for v in x],
            "y": [r3(v) for v in y],
            "east": [r3(v) for v in east],
            "north": [r3(v) for v in north],
            "radial": [r3(v) for v in radial],
            "tangential": [r3(v[1]) for v in rt],
            "temperature": [round(float(v), 1) if np.isfinite(v) else None for v in temp],
            "radial_rate": r3(fit.rate / 365.25) if fit else 0.0,
            "radial_rate_sigma": r3(fit.rate_sigma / 365.25) if fit else 0.0,
        }

    # --- EDM -------------------------------------------------------------------------------------

    @staticmethod
    def measurement_out(m: Measurement) -> dict[str, Any]:
        """The API form of a measurement."""
        return {
            "name": f"{DOMAIN}edmLines/{m.line_id}/measurements/{m.id}",
            "id": m.id,
            "line_id": m.line_id,
            "measured_at": iso(m.measured_at),
            "distance_m": m.distance_m,
            "sigma_mm": m.sigma_mm,
            "temperature_c": m.temperature_c,
            "pressure_hpa": m.pressure_hpa,
            "campaign": m.campaign,
            "notes": m.notes,
            "recorded_by": m.recorded_by,
            "source": m.source,
        }

    def measurements(self, line_id: str) -> list[Measurement]:
        """A line's measurements (cached per version); 404 for an unknown line."""
        if self.net.line(line_id) is None:
            raise ApiError(404, f"no EDM line {line_id}")
        return self.cached(("edm", line_id), lambda: self.store.measurements(line_id))

    def edm_lines(self, w: Window) -> list[dict[str, Any]]:
        """The lines with their change and rate over the window."""
        out = []
        for line in self.net.edm:
            all_ = self.measurements(line.id)
            inw = [m for m in all_ if w.start <= m.measured_at.timestamp() <= w.end]
            b = self.net.local(line.benchmark.lon, line.benchmark.lat)
            r = self.net.local(line.reflector.lon, line.reflector.lat)
            t = np.array([m.measured_at.timestamp() for m in inw])
            d = np.array([(m.distance_m - inw[0].distance_m) * 1000 for m in inw]) if inw else np.zeros(0)
            fit = fit_component(t, d, np.array([m.sigma_mm for m in inw]), False, []) if len(inw) >= 3 else None
            last = all_[-1] if all_ else None
            out.append(
                {
                    "name": f"{DOMAIN}edmLines/{line.id}",
                    "id": line.id,
                    "title": line.title,
                    "benchmark": _point(line.benchmark),
                    "reflector": _point(line.reflector),
                    "length_m": round(last.distance_m if last else math.hypot(r.e - b.e, r.n - b.n), 3),
                    "azimuth_deg": round(az_of(b, r), 1),
                    "last_measured_at": iso(last.measured_at) if last else None,
                    "measurements": len(inw),
                    "change_mm": round(float(d[-1]), 1) if len(inw) >= 2 else None,
                    "rate_mm_per_day": r2(fit.rate / 365.25) if fit else None,
                }
            )
        return out

    # --- summary ---------------------------------------------------------------------------------

    def _radial_index(self, vs: list[dict[str, Any]]) -> tuple[float, float, int]:
        sw = s = 0.0
        n = 0
        mon = set(self.net.monitoring)
        for v in vs:
            if v["station"] not in mon:
                continue
            r, _ = rt_of(v["ve"], v["vn"], self.summit_local(v["station"]), EN(0, 0))
            sig = max(1e-6, math.hypot(v["se"], v["sn"]) / math.sqrt(2))
            sw += 1 / sig**2
            s += r / sig**2
            n += 1
        return (s / sw, math.sqrt(1 / sw), n) if n else (0.0, 0.0, 0)

    @staticmethod
    def classify(rate: float, sigma: float, n: int) -> str:
        """Inflating, deflating, stable or unknown."""
        if n < 3:
            return "unknown"
        if rate > 2 * sigma and rate > 3:
            return "inflating"
        if rate < -2 * sigma and rate < -3:
            return "deflating"
        return "stable"

    def station_states(self) -> list[tuple[str, float | None, float | None, str]]:
        """Each station's first and last epoch and its freshness."""
        now = self.now()
        out = []
        for code in self.net.codes:
            s = self.global_series(code)
            last = float(s.t[-1]) if len(s.t) else None
            age = (now - last) / DAY if last is not None else math.inf
            state = "reporting" if age <= 2 else "late" if age <= 7 else "stopped"
            out.append((code, float(s.t[0]) if len(s.t) else None, last, state))
        return out

    def summary(self, w: Window, reference: str) -> dict[str, Any]:
        """Is the volcano inflating? The state, its numbers and what changed over the window."""
        cur = self.velocities(reference, w, False)
        length = w.end - w.start
        pw = Window(w.start - length, w.start)
        starts = [float(self.global_series(c).t[0]) for c in self.net.codes if len(self.global_series(c).t)]
        history_start = min(starts) if starts else math.inf
        prev = self.velocities(reference, pw, False) if pw.start >= history_start - DAY else None
        ri = self._radial_index(cur["velocities"])
        rp = self._radial_index(prev["velocities"]) if prev else None
        state = self.classify(*ri)
        previous = self.classify(*rp) if rp else "unknown"
        mon = set(self.net.monitoring)
        mv = [v for v in cur["velocities"] if v["station"] in mon]
        up = max(mv, key=lambda v: v["vu"]) if mv else None
        bl = [b for b in self.baselines(w) if b["a"] in mon and b["b"] in mon]
        ext = (
            (min(bl, key=lambda b: b["rate"]) if state == "deflating" else max(bl, key=lambda b: b["rate"]))
            if bl
            else None
        )
        tl = self.tilt(self.net.tilt[0].station, w) if self.net.tilt else None
        lines = [x for x in self.edm_lines(w) if x["rate_mm_per_day"] is not None]
        edm = (
            (
                max(lines, key=lambda x: x["rate_mm_per_day"])
                if state == "deflating"
                else min(lines, key=lambda x: x["rate_mm_per_day"])
            )
            if lines
            else None
        )
        sts = self.station_states()
        lasts = [s[2] for s in sts if s[2] is not None]
        blank: dict[str, Any] = {
            "station": None,
            "value": None,
            "previous": None,
            "event_id": None,
            "title": None,
            "at": None,
        }
        changes: list[dict[str, Any]] = []
        if rp and rp[2] and previous != state:
            changes.append({**blank, "kind": "state_changed", "value": r2(ri[0]), "previous": r2(rp[0])})
        elif rp and rp[2] and abs(ri[0] - rp[0]) > 2 * math.hypot(ri[1], rp[1]):
            changes.append(
                {
                    **blank,
                    "kind": "rate_up" if ri[0] > rp[0] else "rate_down",
                    "value": r2(ri[0]),
                    "previous": r2(rp[0]),
                }
            )
        for code, _, last, st in sts:
            if st in ("stopped", "late"):
                changes.append({**blank, "kind": f"station_{st}", "station": code, "at": iso(last) if last else None})
        inw = [e for e in self.events() if w.start <= e.at.timestamp() <= w.end]
        for e in list(reversed(inw[-4:])):
            changes.append(
                {
                    **blank,
                    "kind": "event",
                    "event_id": e.id,
                    "title": e.title,
                    "at": iso(e.at),
                    "station": e.stations[0] if e.stations else None,
                }
            )
        pm = next((m for m in self.store.models(self.net.volcano.id) if m.preferred), None)
        if pm and pm.created_at.timestamp() >= w.start:
            changes.append(
                {
                    **blank,
                    "kind": "model_preferred",
                    "title": pm.title,
                    "at": iso(pm.created_at),
                    "value": pm.run["source"]["dv_m3_per_yr"],
                }
            )
        return {
            "from": iso(w.start),
            "to": iso(w.end),
            "reference": reference,
            "state": state,
            "previous_state": previous,
            "radial_rate": r2(ri[0]) if ri[2] else None,
            "radial_sigma": r2(ri[1]) if ri[2] else None,
            "uplift": {"station": up["station"], "rate": up["vu"], "sigma": up["su"]} if up else None,
            "extension": {
                "baseline": ext["id"],
                "a": ext["a"],
                "b": ext["b"],
                "rate": ext["rate"],
                "sigma": ext["rate_sigma"],
            }
            if ext
            else None,
            "tilt": {"station": tl["station"], "rate": tl["radial_rate"], "sigma": tl["radial_rate_sigma"]}
            if tl and tl["t"]
            else None,
            "edm": {"line": edm["id"], "rate_mm_per_day": edm["rate_mm_per_day"]} if edm else None,
            "stations": {
                "total": len(sts),
                "reporting": sum(1 for s in sts if s[3] == "reporting"),
                "late": sum(1 for s in sts if s[3] == "late"),
                "stopped": sum(1 for s in sts if s[3] == "stopped"),
            },
            "latest_epoch": iso(max(lasts)) if lasts else None,
            "changes": changes,
        }

    # --- models ----------------------------------------------------------------------------------

    def run_model(self, body: dict[str, Any], actor: str) -> ModelRow:
        """Fit a Mogi source to the velocities of a window; the run as stored (not yet saved)."""
        frm, to = body.get("from"), body.get("to")
        w = self.parse_window(frm if isinstance(frm, str) else None, to if isinstance(to, str) else None)
        if w.end - w.start < MIN_FIT_DAYS * DAY:
            raise ApiError(400, f"the window must span at least {MIN_FIT_DAYS} days")
        ref = body.get("reference")
        reference = self.check_reference(ref if isinstance(ref, str) else None)
        dmin, dmax = body.get("depth_min_km", 0.5), body.get("depth_max_km", 10)
        num = (int, float)
        if not isinstance(dmin, num) or not isinstance(dmax, num) or isinstance(dmin, bool) or isinstance(dmax, bool):
            raise ApiError(400, "depth bounds must lie within 0.2–20 km and span at least 0.5 km")
        if not (dmin >= 0.2 and dmax <= 20 and dmax - dmin >= 0.5):
            raise ApiError(400, "depth bounds must lie within 0.2–20 km and span at least 0.5 km")
        raw = body.get("stations")
        if raw is not None and (not isinstance(raw, list) or not all(isinstance(s, str) for s in raw)):
            raise ApiError(400, "stations must be a list of station codes")
        wanted = list(raw) if raw else self.net.monitoring
        unknown = [s for s in wanted if self.net.station(s) is None]
        if unknown:
            raise ApiError(400, f"unknown stations: {', '.join(unknown)}")
        for key, limit in (("title", 120), ("notes", 2000)):
            v = body.get(key)
            if v is not None and (not isinstance(v, str) or len(v) > limit):
                raise ApiError(400, f"{key} must be text, at most {limit} characters")
        vs = self.velocities(reference, w, False, [s for s in wanted if s != reference])["velocities"]
        if len(vs) < 3:
            raise ApiError(422, "a Mogi fit needs velocities at three stations or more in the window")
        obs = []
        for v in vs:
            at = self.summit_local(v["station"])
            obs.append(
                Observation(
                    v["station"],
                    at.e,
                    at.n,
                    v["ve"] / 1000,
                    v["vn"] / 1000,
                    v["vu"] / 1000,
                    max(v["se"], 0.01) / 1000,
                    max(v["sn"], 0.01) / 1000,
                    max(v["su"], 0.01) / 1000,
                )
            )
        fit = fit_mogi(obs, dmin * 1000, dmax * 1000)
        if fit is None:
            raise ApiError(422, "the fit did not converge")
        ll = from_local(EN(fit.e, fit.n), self.net.origin)
        now = datetime.fromtimestamp(self.now(), timezone.utc)
        title = body.get("title")
        title = title.strip() if isinstance(title, str) and title.strip() else ""
        if not title:
            title = f"Mogi {iso(w.start)[:10]} – {iso(w.end)[:10]}"
        notes = body.get("notes") if isinstance(body.get("notes"), str) else ""
        mid = f"mdl-{secrets.token_hex(4)}"
        residuals = []
        for v, p in zip(vs, fit.predicted, strict=False):
            de, dn, du = v["ve"] - p[0] * 1000, v["vn"] - p[1] * 1000, v["vu"] - p[2] * 1000
            norm = (
                math.sqrt(((de / v["se"]) ** 2 + (dn / v["sn"]) ** 2 + (du / v["su"]) ** 2) / 3)
                if min(v["se"], v["sn"], v["su"]) > 0
                else 0.0
            )
            residuals.append(
                {"station": v["station"], "ve": rr(de), "vn": rr(dn), "vu": rr(du), "normalised": rr(norm)}
            )
        run = {
            "id": mid,
            "title": title,
            "notes": notes,
            "kind": "mogi",
            "method": (
                "Mogi point source in an elastic half-space (Poisson's ratio 0.25); grid search over position "
                "(±6 km) and depth, volume change by weighted least squares at each node, refined on a finer grid "
                "and by bounded nonlinear least squares; 1-sigma from the linearised covariance scaled by the "
                "reduced chi-square"
            ),
            "engine_version": __version__,
            "from": iso(w.start),
            "to": iso(w.end),
            "reference": reference,
            "stations": [v["station"] for v in vs],
            "depth_min_km": float(dmin),
            "depth_max_km": float(dmax),
            "source": {
                "lon": rr(ll.lon, 1e5),
                "lat": rr(ll.lat, 1e5),
                "east_km": rr(fit.e / 1000, 1000),
                "north_km": rr(fit.n / 1000, 1000),
                "depth_km": rr(fit.depth / 1000, 1000),
                "dv_m3_per_yr": round(fit.dv),
                "sigma": {
                    "east_km": rr(fit.sigma[0] / 1000, 1000),
                    "north_km": rr(fit.sigma[1] / 1000, 1000),
                    "depth_km": rr(fit.sigma[2] / 1000, 1000),
                    "dv_m3_per_yr": round(fit.sigma[3]) if math.isfinite(fit.sigma[3]) else 0,
                },
            },
            "fit": {
                "wrms_mm_yr": rr(fit.wrms * 1000),
                "chi2r": rr(fit.chi2r),
                "variance_reduction": rr(fit.variance_reduction, 1000),
            },
            "observed": [{k: v[k] for k in ("station", "ve", "vn", "vu", "se", "sn", "su")} for v in vs],
            "predicted": [
                {"station": v["station"], "ve": rr(p[0] * 1000), "vn": rr(p[1] * 1000), "vu": rr(p[2] * 1000)}
                for v, p in zip(vs, fit.predicted, strict=False)
            ],
            "residuals": residuals,
            "created_by": actor,
            "created_at": iso(now),
        }
        return ModelRow(mid, run, title, str(notes), False, now, self.net.volcano.id)

    @staticmethod
    def model_out(m: ModelRow) -> dict[str, Any]:
        """The API form of a run."""
        return {
            **m.run,
            "name": f"{DOMAIN}models/{m.id}",
            "volcano": m.volcano,
            "title": m.title,
            "notes": m.notes,
            "preferred": m.preferred,
        }


def r3(v: float) -> float:
    """Three decimals."""
    return round(float(v), 3)


def rr(x: float, k: float = 100) -> float:
    """Rounded to 1/k, zero when not finite."""
    return round(x * k) / k if math.isfinite(x) else 0.0


def _point(p: EdmPoint) -> dict[str, Any]:
    return {"site_id": p.site_id, "name": p.name, "lon": p.lon, "lat": p.lat, "height_m": p.height_m}


def _running_median(t: Array, v: Array, half_days: float) -> Array:
    lo = np.searchsorted(t, t - half_days * DAY, side="left")
    hi = np.searchsorted(t, t + half_days * DAY, side="right")
    return np.array([np.median(v[lo[i] : hi[i]]) for i in range(len(v))])


def day_of(t: float) -> date:
    """The UTC day of a time."""
    return datetime.fromtimestamp(t, timezone.utc).date()


def ecef_reference(xyz: tuple[float, float, float]) -> tuple[float, float, float]:
    """Longitude, latitude and height of an ECEF position (for logs)."""
    return ecef_to_geodetic(np.array(xyz))
