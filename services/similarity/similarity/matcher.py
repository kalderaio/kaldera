"""Template matching: templates from a family (its members aligned on the master and stacked) or from one event,
scanned over continuous data an hour at a time with network-stacked normalised cross-correlation.

Per chunk, each template station's correlation is shifted by its moveout and the stations are averaged; the
threshold is median + mad_multiplier·MAD of that chunk's stack, and a detection needs match.min_stations stations
there. Detections closer than a template's length keep the higher. Each is reported to the catalogue (catalogue.py)
when the run posts, and its amplitude ratio to the template's event (the master for a stack; least squares, median
over stations) is kept, so a magnitude relative to that event is log10 of it.

A batch run scans a chosen range with chosen templates; each volcano has one continuous run that scans with its
active templates, match.lag_s behind now. A detection the same template already made (in any run) within the
template's length is not repeated.
"""

from __future__ import annotations

import logging
import threading
import time
from collections.abc import Callable
from datetime import datetime, timedelta, timezone
from typing import Any

import numpy as np

from .settings import Tuning
from .store import Channel, Detection, Run, Store, Template, Trace, new_id
from .waves import Request, Segment, Source
from .xcorr import Array, mad_threshold, peaks, prepare, sliding_ncc, stack

LOG = logging.getLogger("similarity.matcher")
CHUNK_S = 3600.0
TRACE_STEP_S = 1.0
PAD_S = 5.0


def aligned(store: Store, family_id: str) -> tuple[str | None, dict[str, list[tuple[str, int, Array]]]]:
    """A family's master and, per station, each member's window with its shift (samples) onto the master's: the
    members paired directly with the master (single linkage may chain others through a third event)."""
    fam = store.family(family_id)
    if fam is None or fam.master is None:
        return None, {}
    ids = store.members(family_id)
    wins = store.windows(ids)
    pairs = {(p.a, p.b): p for p in store.pairs_among(ids) if fam.master in (p.a, p.b)}
    out: dict[str, list[tuple[str, int, Array]]] = {}
    for st, w in sorted(wins.get(fam.master, {}).items()):
        out[st] = [(fam.master, 0, w.samples)]
        for e in ids:
            if e == fam.master or st not in wins.get(e, {}):
                continue
            p = pairs.get((min(e, fam.master), max(e, fam.master)))
            if p is None or st not in p.lags:
                continue
            lag = p.lags[st] if p.a == fam.master else -p.lags[st]  # e relative to the master
            out[st].append((e, round(lag * w.rate), wins[e][st].samples))
    return fam.master, out


def shifted(x: Array, shift: int) -> Array:
    """x moved earlier by shift samples (later when negative), zero-filled."""
    out = np.zeros_like(x)
    if shift >= 0:
        out[: len(x) - shift] = x[shift:]
    else:
        out[-shift:] = x[: len(x) + shift]
    return out


def family_stack(members: list[tuple[str, int, Array]]) -> Array:
    """The linear stack of unit-energy aligned windows."""
    rows = []
    for _, s, x in members:
        y = shifted(x, s)
        n = float(np.sqrt(np.sum(y * y)))
        if n > 0:
            rows.append(y / n)
    return np.mean(rows, axis=0) if rows else np.zeros(0)


def make_template(
    store: Store,
    tune: Tuning,
    name: str,
    by: str,
    family_id: str | None = None,
    event_id: str | None = None,
) -> Template:
    """A template from a family (its stack per station) or from one event (its windows); ValueError otherwise."""
    if family_id:
        master, per = aligned(store, family_id)
        if master is None:
            raise ValueError("the family has no members")
        ref = master
    else:
        assert event_id
        ref = event_id
        per = {}
    ev = store.event(ref)
    wins = store.windows([ref]).get(ref, {})
    if ev is None or not wins:
        raise ValueError("the event has no reference-station windows (it is not processed yet)")
    if ev.signature != tune.signature:
        raise ValueError("the event was windowed with other settings; wait until it is processed again")
    chans = []
    for st, w in sorted(wins.items()):
        # A stack carries the master's energy, so amplitude ratios are relative to the master.
        x = family_stack(per[st]) * float(np.linalg.norm(w.samples)) if family_id and st in per else w.samples
        chans.append(Channel(st, w.sid, (w.start - ev.time).total_seconds(), x))
    if len(chans) < tune.match.min_stations:
        raise ValueError(f"needs windows on at least {tune.match.min_stations} stations")
    now = datetime.now(timezone.utc)
    rate = next(iter(wins.values())).rate
    return Template(
        new_id("tpl"),
        tune.volcano,
        name,
        "family" if family_id else "event",
        family_id,
        ref if not family_id else None,
        True,
        ev.time,
        max(ev.duration_s, tune.pre_s + tune.post_s),
        rate,
        tune.signature,
        chans,
        by,
        now,
        now,
    )


def scan(
    tpl: Template,
    segs: dict[str, Segment],
    t0: datetime,
    n: int,
    k: float,
    min_stations: int,
) -> tuple[list[tuple[datetime, float, int, dict[str, float], float | None]], Array, float, float]:
    """Matches of the template whose reference time falls in [t0, t0 + n samples): (time, cc, stations, per-station
    cc, amplitude ratio), the stacked correlation, the threshold and the MAD. segs are band-passed already."""
    ccs: dict[str, Array] = {}
    offs: dict[str, int] = {}
    rate = tpl.rate
    for ch in tpl.channels:
        seg = segs.get(ch.station)
        if seg is None or abs(seg.rate - rate) > 1e-6 or len(ch.samples) == 0:
            continue
        cc = sliding_ncc(ch.samples, seg.samples)
        m = len(ch.samples)
        for a, b in seg.gaps:
            cc[max(0, a - m + 1) : b] = np.nan
        ccs[ch.station] = cc
        offs[ch.station] = round((t0.timestamp() + ch.offset_s - seg.start.timestamp()) * rate)
    stacked, count, lanes = stack(ccs, offs, n)
    stacked[count == 0] = np.nan
    thr, _, mad = mad_threshold(stacked, k)
    sep = round(tpl.duration_s * rate)
    found = []
    for p in peaks(np.nan_to_num(stacked, nan=-1.0), count, lanes, thr, min_stations, sep):
        ratios = []
        for ch in tpl.channels:
            seg = segs.get(ch.station)
            if seg is None or ch.station not in p.station_cc:
                continue
            i = p.index + offs[ch.station]
            x = seg.samples[i : i + len(ch.samples)]
            tt = float(np.dot(ch.samples, ch.samples))
            if len(x) == len(ch.samples) and tt > 0:
                ratios.append(abs(float(np.dot(ch.samples, x)) / tt))
        when = t0 + timedelta(seconds=p.index / rate)
        found.append((when, round(p.cc, 4), p.stations, p.station_cc, float(np.median(ratios)) if ratios else None))
    return found, stacked, float(thr), mad


def decimate_max(x: Array, step: int) -> Array:
    """The maximum of each step samples (NaN where all are NaN)."""
    m = len(x) // step
    if m == 0:
        return np.zeros(0)
    y = x[: m * step].reshape(m, step)
    with np.errstate(all="ignore"):
        return np.where(np.all(np.isnan(y), axis=1), np.nan, np.nanmax(np.where(np.isnan(y), -np.inf, y), axis=1))


Reporter = Callable[[Detection, Template, Tuning], tuple[str, str | None]]


class Matcher:
    """Scans templates over continuous data for batch and continuous runs."""

    def __init__(self, store: Store, source: Source, report: Reporter | None = None) -> None:
        self.store = store
        self.source = source
        self.report = report

    def segments(self, tpls: list[Template], tune: Tuning, t0: datetime, t1: datetime) -> dict[str, Segment]:
        """The band-passed data the templates need for reference times in [t0, t1)."""
        lo = min(ch.offset_s for t in tpls for ch in t.channels)
        hi = max(ch.offset_s + len(ch.samples) / t.rate for t in tpls for ch in t.channels)
        stations = sorted({ch.station for t in tpls for ch in t.channels})
        reqs = [
            Request(s, tune.channel, t0 + timedelta(seconds=lo - PAD_S), t1 + timedelta(seconds=hi + PAD_S))
            for s in stations
        ]
        segs = self.source.fetch(reqs)
        for seg in segs.values():
            seg.samples = prepare(
                seg.samples, seg.rate, tune.band_hz, taper=min(0.05, PAD_S / max(len(seg.samples) / seg.rate, 1))
            )
        return segs

    def chunk(self, run: Run, tpls: list[Template], tune: Tuning, t0: datetime, t1: datetime) -> dict[str, int]:
        """Scan [t0, t1) with the templates; returns counts of detections by outcome."""
        segs = self.segments(tpls, tune, t0, t1)
        counts: dict[str, int] = {}
        for tpl in tpls:
            n = round((t1 - t0).total_seconds() * tpl.rate)
            found, stacked, thr, mad = scan(tpl, segs, t0, n, tune.match.mad_multiplier, tune.match.min_stations)
            step = max(1, round(TRACE_STEP_S * tpl.rate))
            self.store.put_trace(Trace(run.id, tpl.id, t0, step / tpl.rate, thr, decimate_max(stacked, step)))
            for when, cc, nst, per, ratio in found:
                d = Detection(
                    new_id("det"),
                    run.id,
                    tpl.id,
                    tune.volcano,
                    tpl.family_id,
                    when,
                    cc,
                    round(thr, 4),
                    round(mad, 5),
                    nst,
                    per,
                    None if ratio is None else round(ratio, 4),
                    None,
                    "recorded",
                    datetime.now(timezone.utc),
                )
                if not self.store.add_detection(d, tpl.duration_s):
                    continue
                outcome = "recorded"
                if run.post and self.report is not None:
                    try:
                        outcome, eid = self.report(d, tpl, tune)
                    except Exception as e:  # the catalogue refused or is away; the detection stays recorded
                        LOG.warning("detection %s not reported: %s", d.id, e)
                        outcome, eid = "failed", None
                    self.store.set_outcome(d.id, eid, outcome)
                counts[outcome] = counts.get(outcome, 0) + 1
        return counts

    def run_batch(self, run: Run, tune: Tuning, stop: threading.Event | None = None) -> Run:
        """Scan a batch run's range chunk by chunk, resuming from its cursor; cancellation is checked per chunk."""
        tpls = [t for t in (self.store.template(i) for i in run.templates) if t is not None]
        tpls = [t for t in tpls if t.signature == tune.signature]
        if not tpls:
            return self.store.update_run(
                run.id, status="failed", error="no template matches the volcano's settings", finished_at=_now()
            )
        cur = run.cursor or run.start
        stats = dict(run.stats)
        t_start = time.monotonic()
        total = max((run.end - run.start).total_seconds(), 1.0)
        while cur < run.end:
            fresh = self.store.run(run.id)
            if fresh is None or fresh.status == "cancelled" or (stop is not None and stop.is_set()):
                return fresh or run
            nxt = min(cur + timedelta(seconds=CHUNK_S), run.end)
            try:
                counts = self.chunk(run, tpls, tune, cur, nxt)
            except Exception as e:
                LOG.exception("run %s failed", run.id)
                return self.store.update_run(run.id, status="failed", error=str(e)[:500], finished_at=_now())
            for key, v in counts.items():
                stats[key] = stats.get(key, 0) + v
            stats["detections"] = sum(stats.get(k, 0) for k in ("created", "merged", "matched", "recorded", "failed"))
            stats["seconds_scanned"] = stats.get("seconds_scanned", 0) + (nxt - cur).total_seconds()
            stats["elapsed_s"] = round(stats.get("elapsed_s", 0) + time.monotonic() - t_start, 2)
            t_start = time.monotonic()
            cur = nxt
            run = self.store.update_run(
                run.id, cursor=cur, progress=round((cur - run.start).total_seconds() / total, 4), stats=stats
            )
        return self.store.update_run(run.id, status="done", progress=1.0, finished_at=_now())

    def continuous(self, tune: Tuning, now: datetime) -> Run | None:
        """Bring the volcano's continuous run up to match.lag_s before now with its active templates."""
        tpls = [t for t in self.store.templates(tune.volcano) if t.active and t.signature == tune.signature]
        rid = f"continuous-{tune.volcano}"
        run = self.store.run(rid)
        until = now - timedelta(seconds=tune.match.lag_s)
        until = until.replace(microsecond=0)
        if run is None:
            run = Run(
                rid, tune.volcano, "continuous", [], until - timedelta(hours=1), until, True, "running", "service", now
            )
            run.cursor = run.start
            self.store.put_run(run)
        ids = [t.id for t in tpls]
        if not tpls:
            if run.templates:
                self.store.update_run(rid, templates=[])
            return run
        cur = run.cursor or run.start
        # A continuous run that fell far behind catches up over the last day only.
        cur = max(cur, until - timedelta(days=1))
        stats = dict(run.stats)
        while (until - cur).total_seconds() >= 60:
            nxt = min(cur + timedelta(seconds=CHUNK_S), until)
            t = time.monotonic()
            counts = self.chunk(run, tpls, tune, cur, nxt)
            for key, v in counts.items():
                stats[key] = stats.get(key, 0) + v
            stats["detections"] = sum(stats.get(k, 0) for k in ("created", "merged", "matched", "recorded", "failed"))
            stats["seconds_scanned"] = stats.get("seconds_scanned", 0) + (nxt - cur).total_seconds()
            stats["elapsed_s"] = round(stats.get("elapsed_s", 0) + time.monotonic() - t, 2)
            cur = nxt
            run = self.store.update_run(rid, cursor=cur, end=cur, templates=ids, stats=stats, status="running")
        return run


def _now() -> datetime:
    return datetime.now(timezone.utc)


def run_out(r: Run) -> dict[str, Any]:
    """A run in the API's form."""
    return {
        "name": f"//similarity.openkaldera.org/runs/{r.id}",
        "id": r.id,
        "volcano": r.volcano,
        "mode": r.mode,
        "templates": r.templates,
        "start": iso(r.start),
        "end": iso(r.end),
        "post": r.post,
        "status": r.status,
        "progress": r.progress,
        "cursor": iso(r.cursor) if r.cursor else None,
        "stats": r.stats,
        "error": r.error,
        "created_by": r.created_by,
        "created_at": iso(r.created_at),
        "started_at": iso(r.started_at) if r.started_at else None,
        "finished_at": iso(r.finished_at) if r.finished_at else None,
    }


def iso(t: datetime) -> str:
    """RFC 3339 in UTC with milliseconds."""
    return t.astimezone(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
