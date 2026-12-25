"""What platform applications share: a health server, SeedLink input, archive replay, and following
the event catalogue. ObsPy is imported only by the functions that need it, so the SDK still installs without it.
"""

from __future__ import annotations

import json
import logging
import os
import socket
import threading
import time
from collections.abc import Callable, Iterator, Mapping
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import TYPE_CHECKING, Any

from . import version
from .client import Client, Event, PlatformError

if TYPE_CHECKING:
    from obspy import Trace

    from .lease import Leader

__all__ = [
    "AutomaticCatalogues",
    "follow_catalogue",
    "follow_seedlink",
    "replay_records",
    "report_to_health",
    "run_minutes",
    "serve_health",
]

LOG = logging.getLogger("kaldera.runtime")


def report_to_health(
    client: Client | None = None,
    interval_s: float = 30.0,
    stop: threading.Event | None = None,
) -> threading.Thread:
    """Send the health service this process's build every interval_s in the background, for a worker health has no
    address to read. Failures are logged and retried at the next interval; the work goes on without health.

    The instance is POD_NAME, else the host name.
    """
    c = client or Client(timeout=5.0)
    instance = os.environ.get("POD_NAME") or socket.gethostname()
    started = datetime.now(timezone.utc)
    halt = stop or threading.Event()

    def loop() -> None:
        failing = False
        while True:
            try:
                c.report_heartbeat(instance, started, version.info())
                if failing:
                    LOG.info("heartbeat: health reached again")
                failing = False
            except (PlatformError, OSError, ValueError) as e:
                if not failing:
                    LOG.warning("heartbeat: %s; will keep trying", e)
                failing = True
            if halt.wait(interval_s):
                return

    t = threading.Thread(target=loop, name="heartbeat", daemon=True)
    t.start()
    return t


def serve_health(addr: str, ready: Callable[[], bool]) -> ThreadingHTTPServer:
    """Serve /healthz (always 200 while the process runs), /readyz (200 when ready() is true) and /version in the
    background. /readyz and /version carry the platform version in their headers. With KALDERA_HEALTH_URL set,
    also report_to_health: for a worker the health service has no address for.

    addr is "host:port" or ":port".
    """
    if os.environ.get("KALDERA_HEALTH_URL"):
        report_to_health()
    host, _, port = addr.rpartition(":")

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self) -> None:
            body = b""
            if self.path == "/healthz":
                code = 200
            elif self.path == "/readyz":
                code = 200 if ready() else 503
            elif self.path == "/version":
                code, body = 200, json.dumps(version.info()).encode()
            else:
                code = 404
            self.send_response(code)
            if self.path in ("/readyz", "/version"):
                for k, v in version.headers().items():
                    self.send_header(k, v)
            if body:
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            if body:
                self.wfile.write(body)

        def log_message(self, *args: object) -> None:
            pass

    srv = ThreadingHTTPServer((host or "0.0.0.0", int(port)), Handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv


def seedlink_select(client: Client, channels: str) -> str:
    """The SeedLink stream selection (NET_STA:CHA,...) of every station with channels matching the pattern."""
    inv = client.get_stations(level="channel", channel=channels)
    return ",".join(sorted({f"{n.code}_{s.code}:{channels}" for n in inv for s in n}))


def _packet_handler(
    sel: str,
    current: Callable[[], str],
    check_s: float,
    on_trace: Callable[[Trace], None],
    packet: Any,  # noqa: ANN401
) -> Callable[[int, Any], bool]:
    """SLClient's handler: on_trace for each data record; True (stop) when the selection is no longer current."""
    checked = [time.monotonic()]

    def handle(_count: int, pkt: Any) -> bool:  # noqa: ANN401 (ObsPy's SLPacket, untyped)
        if time.monotonic() - checked[0] > check_s:
            checked[0] = time.monotonic()
            if current() != sel:
                LOG.info("SeedLink selection changed; reconnecting")
                return True
        if pkt is None or pkt == packet.SLNOPACKET or pkt == packet.SLERROR:
            return False
        tr = pkt.get_trace()
        if tr is not None and tr.stats.sampling_rate:
            on_trace(tr)
        return False

    return handle


def follow_seedlink(
    server: str,
    select: str | Callable[[], str],
    on_trace: Callable[[Trace], None],
    retry_s: float = 5.0,
    check_s: float = 10.0,
) -> None:
    """Read SeedLink forever and call on_trace for each data record; reconnect after any failure.

    select is the stream selection (NET_STA:CHA,...), or a function giving it now: it is asked again every check_s
    while records arrive, and a new selection reconnects with it. An empty selection waits.
    """
    from obspy.clients.seedlink.slclient import SLClient
    from obspy.clients.seedlink.slpacket import SLPacket

    current: Callable[[], str] = select if callable(select) else (lambda: select)
    while True:
        sel = current()
        if not sel:
            time.sleep(retry_s)
            continue
        handle = _packet_handler(sel, current, check_s, on_trace, SLPacket)
        LOG.info("following %s on %s", sel, server)
        try:
            sl = SLClient(timeout=30)  # without one, ObsPy fails to connect (it compares against None)
            sl.slconn.set_sl_address(server)
            sl.multiselect = sel
            sl.initialize()
            sl.run(packet_handler=handle)
            if current() != sel:
                continue
        except Exception as e:  # the SeedLink client raises many kinds; any of them means reconnect
            LOG.warning("SeedLink: %s; reconnecting", e)
        time.sleep(retry_s)


def replay_records(client: Client, start: str, end: str, channels: str) -> Iterator[Trace]:
    """An archived window as SeedLink would have delivered it: one-second records, in time order across stations.

    Feeding a station's whole minute at once would make a network detector judge other stations' triggers late.
    """
    from obspy import UTCDateTime

    t, t1 = UTCDateTime(start), UTCDateTime(end)
    while t < t1:
        stop = min(t + 60, t1)
        st = client.get_waveforms("*", "*", "*", channels, t, stop)
        pieces = []
        for tr in st:
            dt = tr.stats.delta
            tr.trim(t, stop - dt / 2)  # dataselect returns whole records, past the minute
            pieces += [p for p in tr.slide(window_length=1.0 - dt * 1.5, step=1.0) if p.stats.npts]
        yield from sorted(pieces, key=lambda p: (p.stats.starttime, p.id))
        t += 60


class AutomaticCatalogues:
    """The catalogues an automatic application works on: main, and every active one whose settings.automatic names
    its task (measure, locate or classify). Follow the stream with catalogue="*" and keep the changes follows()
    accepts."""

    def __init__(self, client: Client, task: str, max_age_s: float = 60.0) -> None:
        self.client, self.task, self.max_age_s = client, task, max_age_s
        self.ids = ["main"]
        self.at = 0.0

    def refresh(self) -> list[str]:
        """Read the catalogues again; a platform without catalogues has main only."""
        try:
            cats = self.client.catalogues()
        except PlatformError as e:
            if e.status != 404:
                raise
            cats = []
        on = [c for c in cats if self.task in (c.get("settings") or {}).get("automatic", [])]
        self.ids = ["main"] + [c["id"] for c in on if c["id"] != "main" and not c.get("archived_at")]
        self.at = time.monotonic()
        return self.ids

    def follows(self, ev: Event) -> bool:
        """Whether the event's catalogue is one to work on; an unknown one refreshes the list (at most every
        max_age_s), as its settings may just have changed."""
        cat = ev.get("catalogue") or "main"
        if cat not in self.ids and time.monotonic() - self.at > self.max_age_s:
            self.refresh()
        return cat in self.ids


def follow_catalogue(
    client: Client,
    on_change: Callable[[str, Event], None],
    backfill: Callable[[datetime, datetime], None] | None = None,
    backfill_hours: float = 24.0,
    on_connected: Callable[[bool], None] | None = None,
    catalogue: str = "main",
    leader: Leader | None = None,
) -> None:
    """Follow a catalogue's changes forever (catalogue="*": every one the token may read): on_change(action, event)
    for each.

    Before following, and again after every disconnection, backfill(start, end) is called for the window that may
    have been missed (backfill_hours at first, then the last hour), so nothing is lost while away.

    With leader (kaldera.lease), every replica follows the stream (and so stays ready) but only the leader calls
    on_change and backfill; a replica that becomes leader backfills first (backfill_hours the first time, then the
    last hour), so the changes its predecessor had not finished are done.
    """
    lock = threading.Lock()
    leads = leader.is_leader if leader is not None else (lambda: True)

    def gated(action: str, ev: Event) -> None:
        if leads():
            with lock:
                on_change(action, ev)

    def catch_up(hours: float) -> None:
        while leads():
            try:
                now = datetime.now(timezone.utc)
                with lock:
                    if backfill is not None:
                        backfill(now - timedelta(hours=hours), now + timedelta(hours=1))
                return
            except (PlatformError, OSError, ValueError) as e:
                LOG.warning("catching up failed, will retry: %s", e)
                time.sleep(30)

    if leader is not None:
        elected = [backfill_hours]

        def on_leadership(is_leader: bool) -> None:
            if is_leader:
                hours, elected[0] = elected[0], 1.0
                threading.Thread(target=catch_up, args=(hours,), name="catch-up", daemon=True).start()

        leader.add_listener(on_leadership)

    hours, first = backfill_hours, True
    while True:
        try:
            if backfill is not None and leader is None:
                now = datetime.now(timezone.utc)
                backfill(now - timedelta(hours=hours), now + timedelta(hours=1))
            elif not first:
                catch_up(1.0)
            hours, first = 1.0, False
            for action, ev in client.event_changes(catalogue=catalogue):
                if on_connected is not None:
                    on_connected(True)
                gated(action, ev)
        except (PlatformError, OSError, ValueError) as e:
            LOG.warning("will reconnect: %s", e)
        if on_connected is not None:
            on_connected(False)
        time.sleep(5)


def _load_done(path: str) -> dict[str, float]:
    try:
        with open(path) as f:
            done = json.load(f).get("done")
    except (OSError, ValueError):
        return {}
    return {k: float(v) for k, v in done.items()} if isinstance(done, dict) else {}


def _save_done(path: str, done: Mapping[str, float]) -> None:
    os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
    tmp = path + ".tmp"
    with open(tmp, "w") as f:
        json.dump({"done": dict(done)}, f)
    os.replace(tmp, path)


def run_minutes(
    jobs: Callable[[], Mapping[str, int]],
    compute: Callable[[str, float, float], object],
    state_path: str,
    leader: Leader | None = None,
    progress: Callable[[], None] = lambda: None,
    sleep: Callable[[float], None] = time.sleep,
) -> None:
    """Compute whole minutes forever, per volcano: jobs() gives each volcano to work on now with its lag (seconds
    after a minute ends before it is computed); compute(volcano, start, end) does [start, end) in Unix seconds.

    Each volcano resumes from the minute it last finished (kept in state_path), or the last hour. A volcano that
    appears starts from the last hour; one that disappears is forgotten. progress() is called while all is well
    (and while a follower waits, with leader). Errors are logged and retried on the next pass.
    """
    leads = leader.is_leader if leader is not None else (lambda: True)
    done: dict[str, float] | None = None
    while True:
        if not leads():
            done = None
            progress()
            sleep(5)
            continue
        if done is None:
            done = _load_done(state_path)
        now, ok = time.time(), True
        current = jobs()
        for vid, lag in sorted(current.items()):
            until = float(int((now - lag) // 60) * 60)
            start = done.get(vid, until - 3600)
            if until <= start:
                continue
            try:
                compute(vid, start, until)
                done[vid] = until
            except (PlatformError, OSError) as e:
                ok = False
                LOG.warning("%s: will retry: %s", vid, e)
        done = {k: v for k, v in done.items() if k in current}
        if ok:
            progress()
        _save_done(state_path, done)
        sleep(15)
