"""Command line: serve (the API and the daily noise job), migrate, or benchmark one station-pair-day.

Environment:
  FORECAST_ADDR             listen address (default :8124)
  FORECAST_DATABASE_URL     Postgres; FORECAST_STORE=memory keeps everything in memory instead (tests, trials)
  FORECAST_MIGRATE          auto (migrate at start, development) or check (refuse to start while pending)
  FORECAST_IAM_URL          IAM, which decides every caller's permissions (default http://localhost:8091)
  FORECAST_DEFORMATION_URL  the deformation service, for tilt (default http://localhost:8113)
  FORECAST_NOISE_EVERY      seconds between noise passes (default 900); 0 turns the noise job off
  FORECAST_NOISE_DAYS       days correlated per volcano and pass at most (default 7)
  KALDERA_TOKEN, KALDERA_FDSN_URL, KALDERA_EVENTS_URL  the service's own token (service:forecast, viewer of
                            the platform) and the platform it reads
  LEADER_LEASE, POD_NAME    leader election among replicas (kaldera.lease): only the leader runs the noise job
  SHUTDOWN_DRAIN_DELAY      seconds unready before stopping (default 5); LOG_FORMAT=json, LOG_LEVEL
  KALDERA_ENV=production    refuses development credentials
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
from typing import Any

from .server import JsonFormatter, Readiness, serve
from .settings import Noise, tunings
from .store import MemoryStore, PgStore, Store

LOG = logging.getLogger("forecast")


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
    if env("KALDERA_TOKEN").startswith("dev-") or "-dev@" in env("FORECAST_DATABASE_URL"):
        sys.exit("forecast: development credentials refused in production")


def open_store() -> Store:
    """Postgres (migrated or checked), or memory when asked."""
    if env("FORECAST_STORE") == "memory":
        return MemoryStore()
    url = env("FORECAST_DATABASE_URL")
    if not url:
        sys.exit("forecast: FORECAST_DATABASE_URL is required (or FORECAST_STORE=memory)")
    import psycopg

    from . import migrate

    for attempt in range(30):
        try:
            with psycopg.connect(url, autocommit=True, connect_timeout=5) as conn:
                if env("FORECAST_MIGRATE", "auto") == "auto":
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
        sys.exit("forecast: KALDERA_TOKEN is required")
    from kaldera import Client

    return Client()


class Volcanoes:
    """The volcanoes' settings, re-read from the events service, as noise settings and display names."""

    def __init__(self, c: Any) -> None:  # noqa: ANN401
        from kaldera.settings import VolcanoSettings

        self._t: dict[str, Noise] = {}
        self._names: dict[str, str] = {}
        self.settings = VolcanoSettings(c, on_change=lambda _ch: self._apply())

    def _apply(self) -> None:
        raw = self.settings.all()
        self._t = tunings(raw)
        self._names = {k: str(v.get("display_name") or k) for k, v in raw.items()}

    def tunings(self) -> dict[str, Noise]:
        """Every volcano's noise settings."""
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
    from .inputs import PlatformInputs, http_get
    from .noise import NoiseJob, PlatformWaveforms

    refuse_dev_credentials()
    store = open_store()
    c = client()
    vols = Volcanoes(c)
    job = NoiseJob(store, PlatformWaveforms(c))
    inputs = PlatformInputs(
        http_get(lambda: str(c.token)),
        c.events_url,
        c.fdsn_url,
        env("FORECAST_DEFORMATION_URL", "http://localhost:8113"),
    )
    wake = threading.Event()
    api = Api(store, inputs, vols.tunings, job, vols.names, wake=wake.set)
    authz = Authorizer(env("FORECAST_IAM_URL", "http://localhost:8091"))

    def db_ok() -> bool:
        store.ping()
        return True

    ready = Readiness({"database": db_ok, "iam": authz.ready, "settings": lambda: vols.settings.loaded})
    addr = env("FORECAST_ADDR", ":8124")
    srv = serve(addr, api, authz, ready)
    LOG.info("listening", extra={"addr": addr})
    leader = from_env().start()
    vols.settings.start()
    stop = threading.Event()
    max_days = int(env("FORECAST_NOISE_DAYS", "7"))

    def noise() -> None:
        if not leader.is_leader():
            return
        for t in vols.tunings().values():
            if t.enabled and t.pairs and not stop.is_set():
                p = job.run(t, stop, max_days)
                if p.days or p.empty:
                    LOG.info("%s: %d pair-days correlated, %d empty, %.1f s", t.volcano, p.days, p.empty, p.seconds)

    noise_every = float(env("FORECAST_NOISE_EVERY", "900"))
    if noise_every > 0:
        every(stop, noise_every, noise, "noise", wake)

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
    os.environ["FORECAST_MIGRATE"] = "auto"
    open_store()


def cmd_bench(a: argparse.Namespace) -> None:
    """Time one station-pair-day on this machine."""
    from .bench import run

    print(json.dumps(run(a.rate, a.hours, (a.low, a.high), a.repeat), indent=2))


def main() -> None:
    """Parse the command and run it."""
    setup_logging()
    p = argparse.ArgumentParser(prog="forecast")
    sub = p.add_subparsers(dest="cmd")
    sub.add_parser("serve")
    sub.add_parser("migrate")
    be = sub.add_parser("bench")
    be.add_argument("--rate", type=float, default=100)
    be.add_argument("--hours", type=float, default=24)
    be.add_argument("--low", type=float, default=0.5)
    be.add_argument("--high", type=float, default=2.0)
    be.add_argument("--repeat", type=int, default=3)
    a = p.parse_args()
    {"serve": cmd_serve, "migrate": cmd_migrate, "bench": cmd_bench}.get(a.cmd or "serve", cmd_serve)(a)
