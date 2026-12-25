"""Command line: follow the catalogue; locate one event or a period; relocate a period; estimate station corrections."""

from __future__ import annotations

import argparse
import json
import logging
import os
from datetime import datetime, timedelta, timezone
from typing import Any

import numpy as np
from kaldera import Client, Event, PlatformError, steady
from kaldera.client import parse_sid
from kaldera.lease import from_env
from kaldera.runtime import follow_catalogue
from kaldera.service.authz import Authorizer

from . import __doc__ as package_doc
from . import api
from .associating import Associating
from .config import Volcano
from .follower import App, parse_time, picks_of, wanted
from .locate import Pick
from .nonlinloc import ToolError, corrections_path, estimate_corrections
from .relocate import Located, WaveformFetch, relocate
from .runs import Runs
from .trial import Options, TrialError, locate_trial

LOG = logging.getLogger("locator")


def when(s: str) -> datetime:
    """A time argument: RFC 3339, or hours before now as -48h."""
    if s.endswith("h") and s.startswith("-"):
        return datetime.now(timezone.utc) + timedelta(hours=float(s[:-1]))
    t = parse_time(s)
    return t if t.tzinfo else t.replace(tzinfo=timezone.utc)


def absolute(ev: Event, method: str) -> dict[str, Any] | None:
    """The event's origin of this method."""
    return next((o for o in ev.get("origins") or [] if o.get("method") == method), None)


def located(client: Client, v: Volcano, start: datetime, end: datetime) -> list[Located]:
    """The volcano's events in [start, end) with an absolute origin in its model, oldest first."""
    assert v.model is not None
    method = f"nonlinloc-{v.model.tag}"
    out = []
    for ev in client.list_events(v.id, start, end):
        o = absolute(ev, method)
        if o is None or not wanted("create", ev):
            continue
        out.append(
            Located(
                ev["id"],
                ev["version"],
                parse_time(o["time"]),
                o["latitude"],
                o["longitude"],
                o["depth_km"],
                picks_of(ev),
                o,
            )
        )
    return sorted(out, key=lambda e: e.time)


def waveform_fetch(client: Client, v: Volcano) -> WaveformFetch:
    """Fetches an event's picked channels around its picks, filtered, as {(station, phase): (data, start, delta)}."""
    r = v.relocation
    pre, post = min(r.p_window_s[0], r.s_window_s[0]) - 2, max(r.p_window_s[1], r.s_window_s[1]) + 2

    def fetch(e: Located) -> dict[tuple[str, str], tuple[np.ndarray, datetime, float]]:
        if not e.picks:
            return {}
        t0 = min(p.time for p in e.picks) + timedelta(seconds=pre)
        t1 = max(p.time for p in e.picks) + timedelta(seconds=post)
        sel = {parse_sid(p.sid) for p in e.picks}
        st = client.get_waveforms_bulk([(*s, t0, t1) for s in sorted(sel)])
        steady(st).merge(fill_value="interpolate")  # zeros would make a step as large as the digitizer's offset
        st.detrend("demean")
        st.taper(0.05)
        st.filter("bandpass", freqmin=r.filter_hz[0], freqmax=r.filter_hz[1], zerophase=True)
        out = {}
        for p in e.picks:
            net, sta, loc, cha = parse_sid(p.sid)
            tr = st.select(network=net, station=sta, location=loc, channel=cha)
            if tr:
                start = tr[0].stats.starttime.datetime.replace(tzinfo=timezone.utc)
                out[(p.station, p.phase)] = (tr[0].data.astype(float), start, float(tr[0].stats.delta))
        return out

    return fetch


def put(client: Client, e: Located, loc: dict[str, Any]) -> bool:
    """Write an origin for the event as fetched; False when it has changed since."""
    try:
        client.put_origin(e.id, {**loc, "based_on_version": e.version})
        return True
    except PlatformError as err:
        if err.status in (404, 409):
            LOG.info("skipped %s: it changed or was deleted (%s)", e.id, err.status)
            return False
        raise


def cmd_locate(app: App, a: argparse.Namespace) -> None:
    """Locate a period's events."""
    tried, done = app.locate_window(a.volcano, when(a.start), when(a.end), again=a.again)
    print(json.dumps({"volcano": a.volcano, "tried": tried, "located": done}))


def cmd_relocate(app: App, a: argparse.Namespace) -> None:
    """Relocate a period and write the relocated origins."""
    v = app.volcanoes[a.volcano]
    if not v.nonlinloc:
        raise SystemExit(f"{v.id} is not located with NonLinLoc in a layered model: nothing to relocate")
    events = located(app.client, v, when(a.start), when(a.end))
    fetch = None if a.no_waveforms else waveform_fetch(app.client, v)
    res = relocate(v, events, app.stations, fetch=fetch)
    written = 0
    for e, loc in res.relocated:
        if not a.dry_run:
            written += put(app.client, e, loc)
    summary = {
        "volcano": v.id,
        "events": res.events,
        "pairs": res.pairs,
        "catalogue_dt": res.catalogue_dt,
        "cc_dt": res.cc_dt,
        "clusters": res.clusters,
        "relocated": len(res.relocated),
        "written": written,
    }
    LOG.info("relocation: %s", summary)
    print(json.dumps(summary))


def cmd_corrections(app: App, a: argparse.Namespace) -> None:
    """Estimate station corrections from a period and write them."""
    v = app.volcanoes[a.volcano]
    if not v.nonlinloc:
        raise SystemExit(f"{v.id} is not located with NonLinLoc: station corrections do not apply")
    c = v.corrections
    good = [
        e.picks
        for e in located(app.client, v, when(a.start), when(a.end))
        if (e.origin.get("rms_s") or 0) <= c.max_rms_s
        and e.origin.get("used_phase_count", 0) >= c.min_phases
        and (e.origin.get("azimuthal_gap_deg") or 360) <= c.max_gap_deg
    ]
    if not good:
        raise SystemExit("no well-located events in the period")
    delays, passed = estimate_corrections(app.nll, v, good, app.stations)
    path = corrections_path(v)
    if not a.dry_run:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(delays)
    print(delays, end="")
    print(json.dumps({"volcano": v.id, "events": len(good), "passed": passed, "path": str(path), "enabled": c.enabled}))


def trial_locator(app: App) -> api.LocateFn:
    """Locates one event for the API with the volcano's settings and the stations, loading them when missing."""

    def run(ev: Event, picks: list[Pick], weight: dict[tuple[str, str], float], options: Options) -> dict[str, Any]:
        if not app.volcanoes:
            app.load(app.client.volcanoes())
        if not app.stations:
            app.load_stations()
        v = app.volcanoes.get(ev["volcano"])
        if v is None:
            raise TrialError(f"volcano {ev['volcano']} has no usable location settings")
        try:
            nll = app.nll if v.models else None
        except ToolError as e:
            raise TrialError(f"NonLinLoc is not available: {e}") from e
        return locate_trial(v, picks, weight, app.stations, options, nll)

    return run


def main() -> None:
    """Follow the catalogue, or run one of the batch commands."""
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
    p = argparse.ArgumentParser(description=(package_doc or "locator").split("\n")[0])
    p.add_argument("--event", help="locate this event, print the origin, and exit (nothing is written)")
    sub = p.add_subparsers(dest="command")
    for name, text in (
        ("locate", "locate a period's events that lack an origin of the volcano's method"),
        ("relocate", "relocate a period's NonLinLoc origins with GrowClust"),
        ("corrections", "estimate station corrections from a period's well-located events"),
    ):
        s = sub.add_parser(name, help=text)
        s.add_argument("--volcano", required=True)
        s.add_argument("--start", required=True, help="RFC 3339, or hours ago as -48h")
        s.add_argument("--end", default="-0h")
        if name == "locate":
            s.add_argument("--again", action="store_true", help="also events that already have one")
        else:
            s.add_argument("--dry-run", action="store_true", help="print, write nothing")
        if name == "relocate":
            s.add_argument("--no-waveforms", action="store_true", help="differential times from the picks alone")
    a = p.parse_args()
    app = App(Client())
    if a.event:
        app.refresh()
        ev = app.client.get_event(a.event)
        v = app.volcanoes.get(ev["volcano"])
        print(json.dumps(app.compute(ev, v) if v else None, indent=2))
        return
    if a.command:
        app.refresh()
        if a.volcano not in app.volcanoes:
            raise SystemExit(f"unknown volcano or no location settings: {a.volcano}")
        {"locate": cmd_locate, "relocate": cmd_relocate, "corrections": cmd_corrections}[a.command](app, a)
        return
    leader = from_env().start()
    authz = Authorizer(os.environ.get("LOCATOR_IAM_URL", "http://localhost:8091"))
    api.serve(
        os.environ.get("LOCATOR_HTTP", ":8102"), api.Api(authz, app.client.get_event, trial_locator(app)), app.ready
    )
    app.follow_settings()
    Runs(app, leader.is_leader, waveform_fetch).start()
    Associating(app, leader.is_leader).start()
    follow_catalogue(
        app.client,
        app.on_change,
        app.catch_up,
        float(os.environ.get("LOCATOR_BACKFILL", "24")),
        app.set_connected,
        catalogue="*",
        leader=leader,
    )
