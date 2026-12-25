"""Command line: serve (the API, the worker and automatic runs), migrate, or benchmark an inversion.

Environment:
  MOMENTTENSOR_ADDR           listen address (default :8127)
  MOMENTTENSOR_DATABASE_URL   Postgres; MOMENTTENSOR_STORE=memory keeps runs in memory instead (tests, trials)
  MOMENTTENSOR_MIGRATE        auto (migrate at start, development) or check (refuse to start while pending)
  MOMENTTENSOR_IAM_URL        IAM, which decides every caller's permissions (default http://localhost:8091)
  MOMENTTENSOR_DATA           where Green's functions are cached (default a temporary directory)
  MOMENTTENSOR_BACKFILL_HOURS how far back automatic runs are caught up at first (24)
  KALDERA_TOKEN, KALDERA_FDSN_URL, KALDERA_EVENTS_URL  the service's own token (service:momenttensor:
                              viewer and measurer of the platform) and the platform it reads and posts to
  LEADER_LEASE, POD_NAME      leader election among replicas (kaldera.lease): only the leader follows the
                              catalogue for automatic runs; every replica works the queue
  SHUTDOWN_DRAIN_DELAY        seconds unready before stopping (default 5); LOG_FORMAT=json, LOG_LEVEL
  KALDERA_ENV=production      refuses development credentials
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
from typing import Any

from .server import JsonFormatter, Readiness, serve
from .settings import Tuning, tunings
from .store import MemoryStore, PgStore, Store

LOG = logging.getLogger("momenttensor")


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
    if env("KALDERA_TOKEN").startswith("dev-") or "-dev@" in env("MOMENTTENSOR_DATABASE_URL"):
        sys.exit("momenttensor: development credentials refused in production")


def open_store() -> Store:
    """Postgres (migrated or checked), or memory when asked."""
    if env("MOMENTTENSOR_STORE") == "memory":
        return MemoryStore()
    url = env("MOMENTTENSOR_DATABASE_URL")
    if not url:
        sys.exit("momenttensor: MOMENTTENSOR_DATABASE_URL is required (or MOMENTTENSOR_STORE=memory)")
    import psycopg

    from . import migrate

    for attempt in range(30):
        try:
            with psycopg.connect(url, autocommit=True, connect_timeout=5) as conn:
                if env("MOMENTTENSOR_MIGRATE", "auto") == "auto":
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
        sys.exit("momenttensor: KALDERA_TOKEN is required")
    from kaldera import Client

    return Client()


class Volcanoes:
    """The volcanoes' settings, re-read from the events service, as tunings."""

    def __init__(self, c: Any) -> None:  # noqa: ANN401
        from kaldera.settings import VolcanoSettings

        self._t: dict[str, Tuning] = {}
        self.settings = VolcanoSettings(c, on_change=lambda _ch: self._apply())

    def _apply(self) -> None:
        self._t = tunings(self.settings.all())

    def tunings(self) -> dict[str, Tuning]:
        """Every volcano's tuning."""
        return dict(self._t)


def cmd_serve(_: argparse.Namespace) -> None:
    """Serve until SIGTERM."""
    from kaldera.lease import from_env
    from kaldera.runtime import follow_catalogue

    from .api import Api
    from .authz import Authorizer
    from .follower import Follower
    from .library import Library
    from .runner import Runner
    from .waves import PlatformSource
    from .worker import Worker

    refuse_dev_credentials()
    store = open_store()
    c = client()
    vols = Volcanoes(c)
    wake = threading.Event()
    api = Api(store, c.get_event, vols.tunings, wake=wake.set)
    authz = Authorizer(env("MOMENTTENSOR_IAM_URL", "http://localhost:8091"))

    def db_ok() -> bool:
        store.ping()
        return True

    ready = Readiness({"database": db_ok, "iam": authz.ready, "settings": lambda: vols.settings.loaded})
    addr = env("MOMENTTENSOR_ADDR", ":8127")
    srv = serve(addr, api, authz, ready)
    LOG.info("listening", extra={"addr": addr})
    leader = from_env().start()
    vols.settings.start()
    stop = threading.Event()
    fol = Follower(c, store, vols.tunings, wake=wake.set)
    threading.Thread(
        target=follow_catalogue,
        kwargs={
            "client": c,
            "on_change": fol.on_change,
            "backfill": lambda s, e: fol.backfill(s, e),
            "backfill_hours": float(env("MOMENTTENSOR_BACKFILL_HOURS", "24")),
            "leader": leader,
        },
        name="catalogue",
        daemon=True,
    ).start()
    worker = Worker(store, c, Runner(PlatformSource(c), Library()), vols.tunings)

    def work() -> None:
        while not stop.is_set():
            try:
                worker.drain(stop)
            except Exception:
                LOG.exception("worker failed")
            wake.wait(10)
            wake.clear()

    threading.Thread(target=work, name="worker", daemon=True).start()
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
    os.environ["MOMENTTENSOR_MIGRATE"] = "auto"
    open_store()


def cmd_bench(a: argparse.Namespace) -> None:
    """Time the Green's functions and one inversion of a synthetic event on this machine."""
    from .bench import run

    print(json.dumps(run(a.type, a.repeat), indent=2))


def main() -> None:
    """Parse the command and run it."""
    setup_logging()
    p = argparse.ArgumentParser(prog="momenttensor")
    sub = p.add_subparsers(dest="cmd")
    sub.add_parser("serve")
    sub.add_parser("migrate")
    be = sub.add_parser("bench")
    be.add_argument("--type", default="deviatoric", choices=["full", "deviatoric", "double_couple"])
    be.add_argument("--repeat", type=int, default=3)
    a = p.parse_args()
    {"serve": cmd_serve, "migrate": cmd_migrate, "bench": cmd_bench}.get(a.cmd or "serve", cmd_serve)(a)
