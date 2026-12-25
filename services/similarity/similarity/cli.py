"""Command line: serve (the API, the catalogue follower, batch and continuous template matching, alarm records),
migrate, backfill, recluster, or benchmark the correlation.

Environment:
  SIMILARITY_ADDR             listen address (default :8121)
  SIMILARITY_DATABASE_URL     Postgres; SIMILARITY_STORE=memory keeps everything in memory instead (tests, trials)
  SIMILARITY_MIGRATE          auto (migrate at start, development) or check (refuse to start while pending)
  SIMILARITY_IAM_URL          IAM, which decides every caller's permissions (default http://localhost:8091)
  SIMILARITY_BACKFILL_HOURS   how far back the catalogue is caught up after a disconnection at first (72)
  SIMILARITY_CONTINUOUS_EVERY seconds between continuous scans (60); 0 turns continuous matching off
  KALDERA_TOKEN, KALDERA_FDSN_URL, KALDERA_EVENTS_URL  the service's own token (service:similarity: viewer of
                              the platform, analyst in main) and the platform it reads and posts to
  LEADER_LEASE, POD_NAME      leader election among replicas (kaldera.lease): only the leader follows the
                              catalogue, scans continuously and records alarms; any replica takes batch runs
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
from collections.abc import Callable
from datetime import datetime, timedelta, timezone
from typing import Any

from . import alarms
from .server import JsonFormatter, Readiness, serve
from .settings import Tuning, tunings
from .store import MemoryStore, PgStore, Store

LOG = logging.getLogger("similarity")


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
    if env("KALDERA_TOKEN").startswith("dev-") or "-dev@" in env("SIMILARITY_DATABASE_URL"):
        sys.exit("similarity: development credentials refused in production")


def open_store() -> Store:
    """Postgres (migrated or checked), or memory when asked."""
    if env("SIMILARITY_STORE") == "memory":
        return MemoryStore()
    url = env("SIMILARITY_DATABASE_URL")
    if not url:
        sys.exit("similarity: SIMILARITY_DATABASE_URL is required (or SIMILARITY_STORE=memory)")
    import psycopg

    from . import migrate

    for attempt in range(30):
        try:
            with psycopg.connect(url, autocommit=True, connect_timeout=5) as conn:
                if env("SIMILARITY_MIGRATE", "auto") == "auto":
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
        sys.exit("similarity: KALDERA_TOKEN is required")
    from kaldera import Client

    return Client()


class Volcanoes:
    """The volcanoes' settings, re-read from the events service, as tunings and display names."""

    def __init__(self, c: Any, on_change: Callable[[dict[str, Tuning], dict[str, Tuning]], None] | None = None) -> None:  # noqa: ANN401
        from kaldera.settings import VolcanoSettings

        self.on_change = on_change
        self._t: dict[str, Tuning] = {}
        self._names: dict[str, str] = {}
        self.settings = VolcanoSettings(c, on_change=lambda _ch: self._apply())

    def _apply(self) -> None:
        raw = self.settings.all()
        before, self._t = self._t, tunings(raw)
        self._names = {k: str(v.get("display_name") or k) for k, v in raw.items()}
        if self.on_change is not None:
            self.on_change(before, self._t)

    def tunings(self) -> dict[str, Tuning]:
        """Every volcano's tuning."""
        return dict(self._t)

    def names(self) -> dict[str, str]:
        """Display names."""
        return dict(self._names)


def every(
    stop: threading.Event, seconds: float, fn: Callable[[], None], name: str, wake: threading.Event | None = None
) -> None:
    """Call fn every seconds until stop (sooner when woken), logging failures."""

    def loop() -> None:
        while not stop.is_set():
            try:
                fn()
            except Exception:
                LOG.exception("%s failed", name)
            if wake is not None:
                wake.wait(seconds)
                wake.clear()
            else:
                stop.wait(seconds)

    threading.Thread(target=loop, name=name, daemon=True).start()


def cmd_serve(_: argparse.Namespace) -> None:
    """Serve until SIGTERM."""
    from kaldera.lease import from_env
    from kaldera.runtime import follow_catalogue

    from .api import Api
    from .authz import Authorizer
    from .catalogue import CatalogueReporter, CatalogueRetractor
    from .follower import Follower
    from .matcher import Matcher
    from .multiplets import Multiplets
    from .waves import PlatformSource

    refuse_dev_credentials()
    store = open_store()
    c = client()
    source = PlatformSource(c)
    mult = Multiplets(store, source)
    fol_box: list[Follower] = []
    vols = Volcanoes(c, on_change=lambda b, a: fol_box[0].settings_changed(b, a) if fol_box else None)
    fol = Follower(c, store, mult, vols.tunings)
    fol_box.append(fol)
    matcher = Matcher(store, source, CatalogueReporter(c))
    wake = threading.Event()
    api = Api(store, mult, vols.tunings, vols.names, wake=wake.set, retract=CatalogueRetractor(c))
    authz = Authorizer(env("SIMILARITY_IAM_URL", "http://localhost:8091"))

    def db_ok() -> bool:
        store.ping()
        return True

    ready = Readiness({"database": db_ok, "iam": authz.ready, "settings": lambda: vols.settings.loaded})
    addr = env("SIMILARITY_ADDR", ":8121")
    srv = serve(addr, api, authz, ready)
    LOG.info("listening", extra={"addr": addr})
    leader = from_env().start()
    vols.settings.start()
    stop = threading.Event()

    threading.Thread(
        target=follow_catalogue,
        kwargs={
            "client": c,
            "on_change": fol.on_change,
            "backfill": lambda s, e: fol.backfill(s, e),
            "backfill_hours": float(env("SIMILARITY_BACKFILL_HOURS", "72")),
            "leader": leader,
        },
        name="catalogue",
        daemon=True,
    ).start()

    def batch() -> None:
        while not stop.is_set():
            run = store.claim_run()
            if run is None:
                return
            tune = vols.tunings().get(run.volcano)
            if tune is None:
                store.update_run(
                    run.id, status="failed", error="unknown volcano", finished_at=datetime.now(timezone.utc)
                )
                continue
            LOG.info("run %s: %s to %s with %d templates", run.id, run.start, run.end, len(run.templates))
            out = matcher.run_batch(run, tune, stop)
            LOG.info("run %s %s: %s", run.id, out.status, out.stats)

    every(stop, 10, batch, "batch", wake)

    def continuous() -> None:
        if not leader.is_leader():
            return
        now = datetime.now(timezone.utc)
        for t in vols.tunings().values():
            if t.enabled:
                matcher.continuous(t, now)

    cont_every = float(env("SIMILARITY_CONTINUOUS_EVERY", "60"))
    if cont_every > 0:
        every(stop, cont_every, continuous, "continuous")

    def record() -> None:
        if leader.is_leader():
            alarms.record(store, vols.tunings(), datetime.now(timezone.utc))

    every(stop, 60, record, "alarms")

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
    os.environ["SIMILARITY_MIGRATE"] = "auto"
    open_store()


def cmd_backfill(a: argparse.Namespace) -> None:
    """Process a range of the catalogue now (every event with --force), printing how many."""
    from .follower import Follower
    from .multiplets import Multiplets
    from .waves import PlatformSource

    store = open_store()
    c = client()
    vols = Volcanoes(c)
    vols.settings.refresh()
    fol = Follower(c, store, Multiplets(store, PlatformSource(c)), vols.tunings)
    end = datetime.now(timezone.utc) + timedelta(hours=1)
    n = fol.backfill(end - timedelta(days=a.days), end, a.volcano or None, force=a.force)
    print(json.dumps({"processed": n}))


def cmd_bench(a: argparse.Namespace) -> None:
    """Time one day of 100 Hz data against one template on one station, and a network scan, on this machine."""
    from .bench import run

    print(json.dumps(run(a.hours, a.rate, a.template_s, a.stations, a.repeat), indent=2))


def main() -> None:
    """Parse the command and run it."""
    setup_logging()
    p = argparse.ArgumentParser(prog="similarity")
    sub = p.add_subparsers(dest="cmd")
    sub.add_parser("serve")
    sub.add_parser("migrate")
    bf = sub.add_parser("backfill")
    bf.add_argument("--volcano", default="")
    bf.add_argument("--days", type=float, default=7)
    bf.add_argument("--force", action="store_true")
    be = sub.add_parser("bench")
    be.add_argument("--hours", type=float, default=24)
    be.add_argument("--rate", type=float, default=100)
    be.add_argument("--template-s", type=float, default=4.5)
    be.add_argument("--stations", type=int, default=4)
    be.add_argument("--repeat", type=int, default=3)
    a = p.parse_args()
    {"serve": cmd_serve, "migrate": cmd_migrate, "backfill": cmd_backfill, "bench": cmd_bench}.get(
        a.cmd or "serve", cmd_serve
    )(a)
