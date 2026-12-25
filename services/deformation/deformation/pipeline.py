"""The daily jobs: a GNSS solution per station and day (rapid products first, final ones when they arrive), daily
tilt means, EDM readings from the registry; and, for the simulated network, its history and annotations."""

from __future__ import annotations

import csv
import io
import logging
import math
import re
import threading
from collections.abc import Callable
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
from typing import Any, Protocol

import numpy as np

from . import __version__
from .compute import Engine, iso
from .geodesy import ecef_to_enu, geodetic_to_ecef
from .network import GnssStation, Network, Tiltmeter
from .simulate import ENGINE as SIM_ENGINE
from .simulate import HISTORY_DAYS, Simulation
from .store import Event, Job, Measurement, Solution, Store, TiltDay

LOG = logging.getLogger("deformation.pipeline")
EDM_PARAM = re.compile(r"edm|slope.?distance|jarak", re.I)
RAPID_DAYS = 13  # final products are expected about two weeks after the day
GIVE_UP_DAYS = 60  # a rapid day still without final products after this keeps its rapid solution


class Platform(Protocol):
    """What the jobs read from the platform (the Python SDK's Client)."""

    def segments(self, sids: str, start: datetime, end: datetime) -> Any:  # noqa: ANN401
        """Files of a segment stream starting in [start, end)."""

    def segment_content(self, sid: str, sha256: str) -> bytes:
        """One file's bytes."""

    def export_observations(self, station: str, channel: str, start: datetime, end: datetime) -> bytes:
        """A channel's readings in [start, end) as CSV."""

    def network(self) -> dict[str, Any]:
        """The registry's network document."""


@dataclass
class Outcome:
    """What one pass did."""

    solved: int = 0
    reprocessed: int = 0
    failed: int = 0
    tilt_days: int = 0
    edm_added: int = 0


def _day_bounds(day: date) -> tuple[datetime, datetime]:
    a = datetime(day.year, day.month, day.day, tzinfo=timezone.utc)
    return a, a + timedelta(days=1)


class Pipeline:
    """Runs the jobs for a network."""

    def __init__(
        self,
        net: Network,
        store: Store,
        engine: Engine,
        source: str = "pride",
        platform: Platform | None = None,
        mirror: Any = None,  # noqa: ANN401 (products.ProductMirror)
        pride: Any = None,  # noqa: ANN401 (pride.PrideEngine)
        backfill_days: int = 30,
        now: Callable[[], datetime] | None = None,
    ) -> None:
        self.net = net
        self.store = store
        self.engine = engine
        self.source = source
        self.platform = platform
        self.mirror = mirror
        self.pride = pride
        self.backfill_days = backfill_days
        self.now = now or (lambda: datetime.now(timezone.utc))
        self._sim: Simulation | None = None
        self.last_run: dict[str, Any] = {}

    # --- set-up ----------------------------------------------------------------------------------

    def source_of(self, code: str) -> str:
        """pride or simulation for a station."""
        st = self.net.station(code)
        return (st.source if st and st.source else self.source) or "pride"

    def sim(self) -> Simulation:
        """The simulation, anchored at the first day the service ran (kept in the store)."""
        if self._sim is None:
            anchor = self.store.meta("simulation_anchor")
            if anchor is None:
                anchor = self.now().date().isoformat()
                self.store.set_meta("simulation_anchor", anchor)
            self._sim = Simulation(self.net, date.fromisoformat(anchor))
        return self._sim

    @property
    def simulated(self) -> bool:
        """Whether any station is simulated."""
        return any(self.source_of(c) == "simulation" for c in self.net.codes) or any(
            (t.source or self.source) == "simulation" for t in self.net.tilt
        )

    def seed(self) -> None:
        """For a simulated network: its annotations (once per volcano)."""
        vid = self.net.volcano.id
        if not self.simulated or self.store.meta(f"simulation_seeded:{vid}"):
            return
        sim = self.sim()
        when = datetime(sim.anchor.year, sim.anchor.month, sim.anchor.day, 8, tzinfo=timezone.utc) - timedelta(days=1)
        for e in sim.events():
            eid = f"{e['id']}-{vid}"
            if self.store.event(eid) is None:
                ev = Event(
                    id=eid,
                    kind=str(e["kind"]),
                    at=e["at"],
                    stations=list(e["stations"]),
                    title=str(e["title"]),
                    notes=str(e["notes"]),
                    step=bool(e["step"]),
                    created_by=str(e["created_by"]),
                    created_at=when,
                    updated_at=when,
                    volcano=vid,
                )
                self.store.put_event(ev, "service:deformation", "event.seed")
        self.store.set_meta(f"simulation_seeded:{vid}", "1")

    def seed_model(self) -> None:
        """For a simulated network: one preferred run over the last 90 days, the reference run (once per volcano)."""
        vid = self.net.volcano.id
        if not self.simulated or self.store.meta(f"simulation_model:{vid}") or self.store.models(vid):
            return
        now = self.now()
        self.engine.refresh()
        try:
            m = self.engine.run_model(
                {
                    "title": "Summit source, last 90 days",
                    "notes": "Reference run for the weekly report.",
                    "from": iso(now - timedelta(days=90)),
                    "to": iso(now),
                },
                "analyst@kaldera.local",
            )
        except Exception as e:  # too little data yet: try again on the next pass
            LOG.info("seed model not run yet", extra={"reason": str(e)})
            return
        self.store.put_model(m, "service:deformation", "model.seed")
        self.store.prefer_model(m.id, "service:deformation")
        self.store.set_meta(f"simulation_model:{vid}", m.id)

    # --- one pass --------------------------------------------------------------------------------

    def run_once(self, stop: threading.Event | None = None) -> Outcome:
        """Solve missing days, re-process rapid days, take tilt means and EDM readings."""
        out = Outcome()
        self.seed()
        today = self.now().date()
        for st in self.net.stations:
            if stop and stop.is_set():
                break
            self._gnss_station(st, today, out, stop)
        for t in self.net.tilt:
            self._tilt_station(t, today, out)
        self._edm(today, out)
        self.seed_model()
        self.last_run = {"at": iso(self.now()), **out.__dict__}
        LOG.info("pipeline pass", extra=out.__dict__)
        return out

    def _horizon(self, code: str, today: date) -> date:
        days = HISTORY_DAYS if self.source_of(code) == "simulation" else self.backfill_days
        start = today - timedelta(days=days)
        if self.source_of(code) == "simulation":
            start = max(start, self.sim().start)
        return start

    def _gnss_station(self, st: GnssStation, today: date, out: Outcome, stop: threading.Event | None) -> None:
        have = {s.day: s.product for s in self.store.solutions(st.code)}
        day = self._horizon(st.code, today)
        batch: list[Solution] = []
        while day < today:
            if stop and stop.is_set():
                break
            age = (today - day).days
            cur = have.get(day)
            redo = cur == "rapid" and RAPID_DAYS < age <= GIVE_UP_DAYS
            if (cur is None or redo) and self._due(st.code, day):
                try:
                    s = self.solve(st, day, today, final_only=redo)
                except SolveError as e:
                    out.failed += cur is None
                    self._backoff(st.code, day, str(e))
                else:
                    if s is not None:
                        batch.append(s)
                        out.solved += cur is None
                        out.reprocessed += cur is not None and s.product == "final"
            day += timedelta(days=1)
            if len(batch) >= 200:
                self._flush(batch)
        self._flush(batch)

    def _flush(self, batch: list[Solution]) -> None:
        self.store.put_solutions(batch)
        batch.clear()

    def _due(self, code: str, day: date) -> bool:
        if self.source_of(code) == "simulation":
            return True
        j = self.store.job(code, day)
        return j is None or j.next_try_at <= self.now()

    def _backoff(self, code: str, day: date, error: str) -> None:
        j = self.store.job(code, day) or Job(code, day)
        j.attempts += 1
        j.last_error = error
        j.next_try_at = self.now() + timedelta(hours=min(24.0, 2.0 ** min(j.attempts, 5)))
        self.store.put_job(j)
        LOG.warning("solution failed", extra={"station": code, "day": day.isoformat(), "error": error[-500:]})

    def solve(self, st: GnssStation, day: date, today: date, final_only: bool = False) -> Solution | None:
        """One day's solution with the best products available (final ones only when re-processing); None for a
        simulated day without data."""
        tier = "final" if (today - day).days > RAPID_DAYS else "rapid"
        processed = self.now()
        if self.source_of(st.code) == "simulation":
            r = self.sim().gnss(st, day, tier)
            if r is None:
                return None
            return Solution(
                st.code,
                day,
                tier,
                "simulation",
                r.e,
                r.n,
                r.u,
                r.se,
                r.sn,
                r.su,
                r.fix_rate,
                r.rms_mm,
                r.satellites,
                r.epochs,
                SIM_ENGINE,
                __version__,
                {
                    "orbits": tier,
                    "clocks": tier,
                    "biases": f"{tier} (OSB)",
                    "source": "simulated daily solutions (no RINEX processed)",
                },
                processed,
            )
        return self._solve_pride(st, day, processed, final_only)

    def _solve_pride(self, st: GnssStation, day: date, processed: datetime, final_only: bool) -> Solution:
        from .rinex import join_daily

        if self.platform is None or self.mirror is None or self.pride is None:
            raise SolveError("the PRIDE PPP-AR path is not configured (data API, product mirror, engine)")
        if not st.segments:
            raise SolveError(f"{st.code} names no RINEX segment stream")
        a, b = _day_bounds(day)
        try:
            files = [
                (f["start"], self.platform.segment_content(st.segments, f["sha256"]))
                for f in self.platform.segments(st.segments, a - timedelta(hours=1), b)
            ]
        except Exception as e:  # the SDK raises PlatformError or OSError
            raise SolveError(f"reading RINEX: {e}") from e
        obs = join_daily(files, day)
        if obs is None:
            raise SolveError("no usable RINEX epochs for the day")
        products = self.mirror.get(day, "final") if final_only else self.mirror.best(day)
        if products is None:
            raise SolveError("no final products on the mirror yet" if final_only else "no products on the mirror yet")
        approx = tuple(float(v) for v in geodetic_to_ecef(st.lon, st.lat, st.height_m))
        from .pride import PrideError

        try:
            res = self.pride.solve(st.code, day, obs, products, approx_xyz=approx)
        except PrideError as e:
            raise SolveError(str(e)) from e
        ref = self.store.reference(st.code) or self.store.set_reference(st.code, res.xyz)
        enu, cov = ecef_to_enu(np.array(res.xyz), np.array(res.cov), np.array(ref))
        return Solution(
            st.code,
            day,
            products.tier,
            "pride",
            float(enu[0]),
            float(enu[1]),
            float(enu[2]),
            math.sqrt(max(cov[0, 0], 1e-6)),
            math.sqrt(max(cov[1, 1], 1e-6)),
            math.sqrt(max(cov[2, 2], 1e-6)),
            res.fix_rate,
            res.rms_mm,
            res.satellites,
            res.epochs,
            "PRIDE PPP-AR",
            res.engine_version,
            {
                "orbits": products.orbits,
                "clocks": products.clocks,
                "biases": products.biases,
                "source": products.source,
                "antex": getattr(res, "antex", ""),
            },
            processed,
            xyz=res.xyz,
        )

    # --- tilt ------------------------------------------------------------------------------------

    def _tilt_station(self, t: Tiltmeter, today: date, out: Outcome) -> None:
        source = t.source or self.source
        have = {r.day for r in self.store.tilt(t.station)}
        start = today - timedelta(days=HISTORY_DAYS if source == "simulation" else self.backfill_days)
        if source == "simulation":
            start = max(start, self.sim().start)
        day = start
        while day < today:
            if day not in have:
                row = self.tilt_day(t, day, source)
                if row is not None:
                    self.store.put_tilt(row)
                    out.tilt_days += 1
            day += timedelta(days=1)

    def tilt_day(self, t: Tiltmeter, day: date, source: str | None = None, min_coverage: float = 0.5) -> TiltDay | None:
        """The day's mean tilt and temperature, from the simulation or the data API's channels."""
        source = source or t.source or self.source
        now = self.now()
        if source == "simulation":
            v = self.sim().tilt(t.station, day)
            return TiltDay(t.station, day, v[0], v[1], v[2], 86400, "simulation", now) if v else None
        if self.platform is None or not t.x or not t.y:
            return None
        a, b = _day_bounds(day)
        try:
            x = _csv_values(self.platform.export_observations(t.station, t.x, a, b))
            y = _csv_values(self.platform.export_observations(t.station, t.y, a, b))
            temp = (
                _csv_values(self.platform.export_observations(t.station, t.temperature, a, b)) if t.temperature else []
            )
        except Exception as e:  # the SDK raises PlatformError or OSError
            LOG.warning("tilt day not read", extra={"station": t.station, "day": day.isoformat(), "error": str(e)})
            return None
        # A day needs most of its samples: a partial day's mean is biased by the daily temperature cycle.
        if not x or not y or min(len(x), len(y)) < min_coverage * 86400 / max(1.0, _interval(x)):
            return None
        return TiltDay(
            t.station,
            day,
            float(np.mean([v for _, v in x])),
            float(np.mean([v for _, v in y])),
            float(np.mean([v for _, v in temp])) if temp else None,
            min(len(x), len(y)),
            "dataapi",
            now,
        )

    # --- EDM -------------------------------------------------------------------------------------

    def _edm(self, today: date, out: Outcome) -> None:
        if self.simulated:
            sim = self.sim()
            for line in self.net.edm:
                for m in sim.edm(line, today):
                    if self.store.measurement(str(m["id"])) is None:
                        added = self.store.put_measurement(
                            Measurement(
                                id=str(m["id"]),
                                line_id=line.id,
                                measured_at=m["measured_at"],
                                distance_m=float(m["distance_m"]),
                                sigma_mm=float(m["sigma_mm"]),
                                temperature_c=float(m["temperature_c"]),
                                pressure_hpa=float(m["pressure_hpa"]),
                                campaign=str(m["campaign"]),
                                notes="",
                                recorded_by="analyst@kaldera.local",
                                source="simulation",
                            ),
                            "service:deformation",
                        )
                        out.edm_added += int(added)
        if self.platform is not None:
            out.edm_added += self.ingest_registry()

    def ingest_registry(self) -> int:
        """EDM readings recorded in the registry (manual observations from a line's benchmark to its reflector)."""
        assert self.platform is not None
        try:
            doc = self.platform.network()
        except Exception as e:  # the SDK raises PlatformError or OSError
            LOG.warning("registry not read", extra={"error": str(e)})
            return 0
        added = 0
        for o in doc.get("manual_observations") or []:
            if not EDM_PARAM.search(str(o.get("parameter", ""))) or str(o.get("unit", "")).strip().lower() != "m":
                continue
            line = next(
                (
                    x
                    for x in self.net.edm
                    if x.reflector.site_id == o.get("site_id") and x.benchmark.site_id == o.get("observed_from_site_id")
                ),
                None,
            )
            if line is None or not isinstance(o.get("value"), (int, float)):
                continue
            mid = f"reg-{o.get('id')}"
            if self.store.measurement(mid) is not None:
                continue
            try:
                at = datetime.fromisoformat(str(o["observed_at"]).replace("Z", "+00:00"))
            except (KeyError, ValueError):
                continue
            notes = f"Registry reading {o.get('id')}" + (f": {o['notes']}" if o.get("notes") else "")
            added += self.store.put_measurement(
                Measurement(
                    id=mid,
                    line_id=line.id,
                    measured_at=at,
                    distance_m=float(o["value"]),
                    sigma_mm=3.0,
                    temperature_c=None,
                    pressure_hpa=None,
                    campaign=at.strftime("%Y-%m"),
                    notes=notes[:2000],
                    recorded_by=str(o.get("recorder") or o.get("observer") or "registry"),
                    source="registry",
                ),
                "service:deformation",
            )
        return added

    # --- schedule --------------------------------------------------------------------------------

    def loop(self, stop: threading.Event, every_s: float, on_pass: Callable[[bool], None] | None = None) -> None:
        """Run a pass now and every every_s seconds until stop is set."""
        while not stop.is_set():
            ok = True
            try:
                self.run_once(stop)
            except Exception:
                ok = False
                LOG.exception("pipeline pass failed")
            if on_pass:
                on_pass(ok)
            stop.wait(every_s)


class SolveError(Exception):
    """A day could not be solved yet (no data, no products, the engine failed)."""


def _csv_values(raw: bytes) -> list[tuple[str, float]]:
    """(time, value) rows of the data API's CSV export."""
    rows = list(csv.reader(io.StringIO(raw.decode("utf-8", "replace"))))
    if not rows:
        return []
    head = [h.strip() for h in rows[0]]
    try:
        it, iv = head.index("time"), head.index("value")
    except ValueError:
        return []
    out = []
    for p in rows[1:]:
        if len(p) > max(it, iv):
            try:
                out.append((p[it], float(p[iv])))
            except ValueError:
                continue
    return out


def _interval(rows: list[tuple[str, float]]) -> float:
    """The median sampling interval, seconds (1 when it cannot be told)."""
    if len(rows) < 3:
        return 1.0
    ts = []
    for t, _ in rows[: min(len(rows), 200)]:
        try:
            ts.append(datetime.fromisoformat(t.replace("Z", "+00:00")).timestamp())
        except ValueError:
            return 1.0
    d = np.diff(ts)
    d = d[d > 0]
    return float(np.median(d)) if len(d) else 1.0
