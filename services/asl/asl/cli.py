"""Command line: serve (the API, the live ASL and DR computation, calibrations), migrate, run a window once, or
benchmark.

Environment:
  ASL_ADDR             listen address (default :8122)
  ASL_DATABASE_URL     Postgres; ASL_STORE=memory keeps everything in memory instead (tests, trials)
  ASL_MIGRATE          auto (migrate at start, development) or check (refuse to start while pending)
  ASL_IAM_URL          IAM, which decides every caller's permissions (default http://localhost:8091)
  ASL_TWIN_URL         the twin, whose volcano scene gives the terrain; without it the grid is a cone
  ASL_STATE            where the live computation keeps its progress (default .state/asl.json)
  KALDERA_TOKEN, KALDERA_FDSN_URL, KALDERA_EVENTS_URL, KALDERA_INGEST_URL, KALDERA_PRODUCER
                       the service's own token (service:asl) and the platform it reads from and publishes DR to
  LEADER_LEASE, POD_NAME  leader election among replicas (kaldera.lease): only the leader computes; any replica
                       serves the API and runs calibrations
  SHUTDOWN_DRAIN_DELAY seconds unready before stopping (default 5); LOG_FORMAT=json, LOG_LEVEL
  KALDERA_ENV=production  refuses development credentials
"""

from __future__ import annotations

import argparse
import json
import logging
import os
import signal
import sys
import threading
import time
from collections.abc import Callable
from datetime import datetime
from typing import Any

from .server import JsonFormatter, Readiness, serve
from .settings import Tuning, tunings
from .store import MemoryStore, PgStore, Store

LOG = logging.getLogger("asl")
LAST_OK = [0.0]


def env(key: str, default: str = "") -> str:
    """An environment value."""
    return os.environ.get(key, default).strip()


def setup_logging() -> None:
    """LOG_FORMAT=json for one JSON object per line; LOG_LEVEL."""
    h = logging.StreamHandler(sys.stderr)
    if env("LOG_FORMAT") == "json":
        h.setFormatter(JsonFormatter())
    else:
        h.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(name)s: %(message)s"))
    logging.basicConfig(level=env("LOG_LEVEL", "INFO").upper(), handlers=[h], force=True)


def refuse_dev_credentials() -> None:
    """In production, refuse the development token and database passwords."""
    if env("KALDERA_ENV") != "production":
        return
    if env("KALDERA_TOKEN").startswith("dev-") or "-dev@" in env("ASL_DATABASE_URL"):
        sys.exit("asl: development credentials refused in production")


def open_store() -> Store:
    """Postgres (migrated or checked), or memory when asked."""
    if env("ASL_STORE") == "memory":
        return MemoryStore()
    url = env("ASL_DATABASE_URL")
    if not url:
        sys.exit("asl: ASL_DATABASE_URL is required (or ASL_STORE=memory)")
    import psycopg

    from . import migrate

    for attempt in range(30):
        try:
            with psycopg.connect(url, autocommit=True, connect_timeout=5) as conn:
                if env("ASL_MIGRATE", "auto") == "auto":
                    done = migrate.up(conn)
                    if done:
                        LOG.info("migrations applied", extra={"versions": done})
                else:
                    migrate.check(conn)
            break
        except psycopg.OperationalError as e:
            if attempt == 29:
                raise
            LOG.warning("database not reachable yet", extra={"error": str(e)})
            time.sleep(2)
    return PgStore(url)


def client() -> Any:  # noqa: ANN401 (kaldera.Client)
    """The SDK client as the service's own principal."""
    if not env("KALDERA_TOKEN"):
        sys.exit("asl: KALDERA_TOKEN is required")
    from kaldera import Client

    return Client(producer=env("KALDERA_PRODUCER", "asl"))


class Volcanoes:
    """The volcanoes' settings, re-read from the events service, as tunings and display names."""

    def __init__(self, c: Any) -> None:  # noqa: ANN401
        from kaldera.settings import VolcanoSettings

        self._t: dict[str, Tuning] = {}
        self._names: dict[str, str] = {}
        self.settings = VolcanoSettings(c, on_change=lambda _ch: self._apply())

    def _apply(self) -> None:
        raw = self.settings.all()
        self._t = tunings(raw)
        self._names = {k: str(v.get("display_name") or k) for k, v in raw.items()}

    def tunings(self) -> dict[str, Tuning]:
        """Every volcano's tuning."""
        return dict(self._t)

    def names(self) -> dict[str, str]:
        """Display names."""
        return dict(self._names)


def every(stop: threading.Event, seconds: float, fn: Callable[[], None], name: str, wake: threading.Event) -> None:
    """Call fn every seconds until stop (sooner when woken), logging failures."""

    def loop() -> None:
        while not stop.is_set():
            try:
                fn()
            except Exception:
                LOG.exception("%s failed", name)
            wake.wait(seconds)
            wake.clear()

    threading.Thread(target=loop, name=name, daemon=True).start()


def cmd_serve(_: argparse.Namespace) -> None:
    """Serve until SIGTERM."""
    from kaldera.lease import from_env

    from .api import Api
    from .authz import Authorizer
    from .calibrate import process_queue
    from .pipeline import Pipeline, Publisher, live
    from .waves import PlatformSource

    refuse_dev_credentials()
    store = open_store()
    c = client()
    source = PlatformSource(c, env("ASL_TWIN_URL"))
    pipeline = Pipeline(store, source, Publisher(c))
    vols = Volcanoes(c)
    wake = threading.Event()
    api = Api(store, pipeline, vols.tunings, vols.names, wake=wake.set)
    authz = Authorizer(env("ASL_IAM_URL", "http://localhost:8091"))

    def db_ok() -> bool:
        store.ping()
        return True

    def computing() -> bool:
        lags = [t.lag_s + t.window_s for t in vols.tunings().values() if t.active]
        return not lags or time.time() - LAST_OK[0] <= 180 + max(lags)

    ready = Readiness(
        {"database": db_ok, "iam": authz.ready, "settings": lambda: vols.settings.loaded, "computing": computing}
    )
    addr = env("ASL_ADDR", ":8122")
    srv = serve(addr, api, authz, ready)
    LOG.info("listening", extra={"addr": addr})
    leader = from_env().start()
    vols.settings.start()
    LAST_OK[0] = time.time()
    stop = threading.Event()

    def progress() -> None:
        LAST_OK[0] = time.time()

    threading.Thread(
        target=live,
        args=(pipeline, vols.tunings, env("ASL_STATE", ".state/asl.json"), leader, progress),
        name="live",
        daemon=True,
    ).start()

    def calibrations() -> None:
        process_queue(store, source, vols.tunings)

    every(stop, 10, calibrations, "calibrations", wake)

    done = threading.Event()

    def on_signal(signum: int, _frame: object) -> None:
        LOG.info("stopping", extra={"signal": signum})
        ready.stopping = True
        stop.set()
        wake.set()
        done.set()

    signal.signal(signal.SIGTERM, on_signal)
    signal.signal(signal.SIGINT, on_signal)
    done.wait()
    time.sleep(float(env("SHUTDOWN_DRAIN_DELAY", "5")))
    srv.shutdown()
    LOG.info("stopped")


def cmd_migrate(_: argparse.Namespace) -> None:
    """Apply pending migrations."""
    os.environ["ASL_MIGRATE"] = "auto"
    open_store()


def cmd_once(a: argparse.Namespace) -> None:
    """Compute one volcano's windows in a range now, printing the counts."""
    from .pipeline import Pipeline, Publisher
    from .waves import PlatformSource

    store = open_store()
    c = client()
    vols = Volcanoes(c)
    vols.settings.refresh()
    t = vols.tunings().get(a.volcano)
    if t is None:
        sys.exit(f"asl: unknown volcano {a.volcano}")
    p = Pipeline(store, PlatformSource(c, env("ASL_TWIN_URL")), Publisher(c))
    start, end = (datetime.fromisoformat(x.replace("Z", "+00:00")).timestamp() for x in (a.start, a.end))
    print(json.dumps(p.compute(t, start, end)))


def cmd_bench(a: argparse.Namespace) -> None:
    """Time an hour of 1-minute windows on a square grid on this machine."""
    from .bench import run

    print(json.dumps(run(a.side, a.stations, a.hours, a.rate, a.repeat), indent=2))


def main() -> None:
    """Parse the command and run it."""
    setup_logging()
    p = argparse.ArgumentParser(prog="asl")
    sub = p.add_subparsers(dest="cmd")
    sub.add_parser("serve")
    sub.add_parser("migrate")
    once = sub.add_parser("once")
    once.add_argument("--volcano", required=True)
    once.add_argument("--start", required=True)
    once.add_argument("--end", required=True)
    be = sub.add_parser("bench")
    be.add_argument("--side", type=int, default=100)
    be.add_argument("--stations", type=int, default=8)
    be.add_argument("--hours", type=float, default=1)
    be.add_argument("--rate", type=float, default=100)
    be.add_argument("--repeat", type=int, default=3)
    a = p.parse_args()
    {"serve": cmd_serve, "migrate": cmd_migrate, "once": cmd_once, "bench": cmd_bench}.get(a.cmd or "serve", cmd_serve)(
        a
    )
