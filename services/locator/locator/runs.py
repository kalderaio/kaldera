"""Relocation runs a reviewer starts from the console (the catalogue's /v1/relocations): the leader claims each queued
run of the catalogues it follows, relocates the run's events with its options, reports progress, and posts the
relocated origins for the reviewer to accept or discard. Nothing is written to the events until then."""

from __future__ import annotations

import logging
import math
import threading
import time
import urllib.parse
from collections.abc import Callable
from dataclasses import replace
from datetime import datetime, timezone
from typing import Any

from kaldera import Client, Event, PlatformError

from .config import Volcano
from .follower import App, parse_time, picks_of
from .relocate import Located, WaveformFetch, relocate

LOG = logging.getLogger("locator")
POLL_S = 10.0
HEARTBEAT_S = 2.0
STALE_S = 600.0  # a running run not heard from this long may be taken over (the catalogue's rule)


def _rms(v: float) -> float | None:
    return round(v, 4) if math.isfinite(v) and v >= 0 else None


class AbandonedError(Exception):
    """The run was discarded or taken over while working on it."""


def absolute_origin(ev: Event, v: Volcano, model_tag: str) -> dict[str, Any] | None:
    """The absolute origin a relocation starts from: in the chosen model, else the volcano's, else any NonLinLoc
    origin, else the homogeneous one."""
    origins = [o for o in ev.get("origins") or [] if o.get("evaluation_mode") != "manual"]
    own = f"nonlinloc-{v.model.tag}" if v.model else ""
    for want in (f"nonlinloc-{model_tag}", own):
        found = next((o for o in origins if want and o.get("method") == want), None)
        if found:
            return dict(found)
    for prefix in ("nonlinloc-", "grid-"):
        found = next((o for o in origins if str(o.get("method", "")).startswith(prefix)), None)
        if found:
            return dict(found)
    return None


class Runs:
    """Works the relocation queue while this replica leads."""

    def __init__(
        self,
        app: App,
        leads: Callable[[], bool],
        fetch_for: Callable[[Client, Volcano], WaveformFetch] | None = None,
        tool: str | None = None,
    ) -> None:
        self.app = app
        self.client = app.client
        self.leads = leads
        self.fetch_for = fetch_for
        self.tool = tool

    def start(self) -> None:
        """Poll in the background."""
        threading.Thread(target=self.loop, name="relocations", daemon=True).start()

    def loop(self) -> None:
        """Every POLL_S while leading: take the oldest open run and work it."""
        while True:
            if self.leads():
                try:
                    self.poll()
                except (PlatformError, OSError, ValueError) as e:
                    LOG.warning("relocation queue: %s", e)
            time.sleep(POLL_S)

    def open_runs(self) -> list[dict[str, Any]]:
        """Queued runs, and running ones gone quiet, of the catalogues followed, oldest first."""
        out = []
        now = datetime.now(timezone.utc)
        for cat in self.app.catalogues.ids or ["main"]:
            q = urllib.parse.urlencode({"catalogue": cat, "status": "queued,running"})
            for r in self.client._json("GET", f"/v1/relocations?{q}")["runs"]:
                quiet = (now - parse_time(r["updated_at"])).total_seconds() > STALE_S
                if r["status"] == "queued" or quiet:
                    out.append(r)
        return sorted(out, key=lambda r: r["created_at"])

    def poll(self) -> bool:
        """Claim and work one run; whether there was one."""
        for r in self.open_runs():
            try:
                run = self.client._json("POST", f"/v1/relocations/{r['id']}/claim", {})
            except PlatformError as e:
                if e.status in (403, 404, 409):
                    continue
                raise
            self.work(run)
            return True
        return False

    def work(self, run: dict[str, Any]) -> None:
        """Relocate the run's events and post the outcome; a failure is posted as such."""
        rid = run["id"]
        try:
            body = self.relocate(run)
        except AbandonedError:
            LOG.info("relocation %s was discarded or taken over", rid)
            return
        except Exception as e:
            LOG.exception("relocation %s failed", rid)
            body = {"status": "failed", "error": str(e)[:2000], "summary": None, "results": []}
        try:
            self.client._json("PUT", f"/v1/relocations/{rid}/result", body)
        except PlatformError as e:
            if e.status != 409:
                raise
            LOG.info("relocation %s: result refused (%s), it was discarded or taken over", rid, e.status)

    def relocate(self, run: dict[str, Any]) -> dict[str, Any]:
        """The result body for a claimed run."""
        rid, opts = run["id"], run.get("options") or {}
        if not self.app.volcanoes:
            self.app.refresh()
        base = self.app.volcanoes.get(run["volcano"])
        if base is None:
            raise ValueError(f"volcano {run['volcano']} has no location settings")
        v = base.in_model(opts.get("model") or (base.model.name if base.model else None))
        model = v.model
        if not v.nonlinloc or model is None:
            raise ValueError(f"volcano {base.id} has no layered model to relocate in")
        if opts.get("max_pair_km"):
            v = replace(v, relocation=replace(v.relocation, max_pair_km=float(opts["max_pair_km"])))
        if not self.app.stations:
            self.app.load_stations()
        last = [0.0]

        def report(stage: str, done: int, total: int, force: bool = False) -> None:
            if not force and time.monotonic() - last[0] < HEARTBEAT_S:
                return
            last[0] = time.monotonic()
            try:
                self.client._json(
                    "PUT", f"/v1/relocations/{rid}/progress", {"stage": stage, "done": done, "total": total}
                )
            except PlatformError as e:
                if e.status == 409:
                    raise AbandonedError from e
                raise

        ids = run.get("event_ids") or []
        results: dict[str, dict[str, Any]] = {}
        events: list[Located] = []
        for n, eid in enumerate(ids):
            report("events", n, len(ids))
            try:
                ev = self.client.get_event(eid)
            except PlatformError as e:
                if e.status != 404:
                    raise
                results[eid] = {"event_id": eid, "based_on_version": 0, "skipped": "missing"}
                continue
            o = absolute_origin(ev, base, model.tag)
            if ev.get("deleted_at") or o is None:
                results[eid] = {
                    "event_id": eid,
                    "based_on_version": ev["version"],
                    "skipped": "missing" if ev.get("deleted_at") else "no_origin",
                }
                continue
            before = {k: o[k] for k in ("time", "latitude", "longitude", "depth_km", "method")}
            results[eid] = {
                "event_id": eid,
                "based_on_version": ev["version"],
                "before": before,
                "skipped": "not_clustered",
            }
            events.append(
                Located(
                    eid,
                    ev["version"],
                    parse_time(o["time"]),
                    o["latitude"],
                    o["longitude"],
                    o["depth_km"],
                    picks_of(ev),
                    o,
                )
            )
        report("events", len(ids), len(ids), force=True)
        events.sort(key=lambda e: e.time)
        fetch = self.fetch_for(self.client, v) if opts.get("cc") and self.fetch_for else None
        counted = [0]

        def counting(e: Located) -> Any:  # noqa: ANN401
            counted[0] += 1
            report("waveforms", counted[0], len(events))
            assert fetch is not None
            return fetch(e)

        res = relocate(v, events, self.app.stations, fetch=counting if fetch else None, tool=self.tool, progress=report)
        for located, loc in res.relocated:
            rel = res.details.get(located.id)
            r = results[located.id]
            r.pop("skipped", None)
            r["origin"] = {**loc["origin"], "arrivals": loc["arrivals"]}
            if rel is not None:
                r.update(
                    cluster=rel.cluster,
                    diff_times=rel.diff_p + rel.diff_s,
                    rms_p_s=_rms(rel.rms_p),
                    rms_s_s=_rms(rel.rms_s),
                )
        return {
            "status": "done",
            "error": "",
            "summary": {
                "events": res.events,
                "pairs": res.pairs,
                "catalogue_dt": res.catalogue_dt,
                "cc_dt": res.cc_dt,
                "clusters": res.clusters,
                "relocated": len(res.relocated),
                "method": f"growclust-{model.tag}",
            },
            "results": [results[i] for i in ids if i in results],
        }
