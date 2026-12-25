"""Command line: serve (the HTTP API and the daily jobs), migrate, run one pipeline pass, or take one tilt day.

Environment:
  DEFORMATION_ADDR            listen address (default :8113)
  DEFORMATION_DATABASE_URL    Postgres; DEFORMATION_STORE=memory keeps everything in memory instead (tests, trials)
  DEFORMATION_MIGRATE         auto (migrate at start, development) or check (refuse to start while pending)
  DEFORMATION_SEED            an export of the volcanoes' networks written on first start, when the store holds none
                              (default deploy/local/config/deformation.json); afterwards they are settings, changed
                              through /v1/settings and applied within seconds (SETTINGS_INTERVAL, default 5 s)
  DEFORMATION_SOURCE          pride (default) or simulation: where daily solutions come from
  DEFORMATION_IAM_URL         IAM, which decides every caller's permissions (default http://localhost:8091)
  DEFORMATION_PIPELINE        on (default) or off; DEFORMATION_PIPELINE_EVERY seconds between passes (900)
  DEFORMATION_BACKFILL_DAYS   days a pass looks back for unsolved days (30)
  DEFORMATION_PRODUCTS_URL    the product mirror (file://, http(s)://, ftp://); DEFORMATION_PRODUCTS_FINAL_URL for
                              final products when they come from elsewhere; DEFORMATION_PRODUCTS_CACHE local cache
  DEFORMATION_PRIDE_BIN, DEFORMATION_PRIDE_TABLES, DEFORMATION_PRIDE_WORK, DEFORMATION_ANTEX_DIR  PRIDE PPP-AR
  KALDERA_TOKEN, KALDERA_DATA_URL, KALDERA_REGISTRY_URL  the service's own token and the platform it reads
  SHUTDOWN_DRAIN_DELAY        seconds unready before stopping (default 5); LOG_FORMAT=json, LOG_LEVEL
  KALDERA_ENV=production      refuses development credentials
  mirror: DEFORMATION_MIRROR_DIR, and DEFORMATION_UPSTREAM_RAPID_URL, _FINAL_URL, _ANTEX_URL (the archives)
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
from datetime import date, datetime, timezone
from pathlib import Path
from typing import Any

from .authz import Authorizer
from .compute import Engine
from .fleet import Fleet
from .network import Network
from .pipeline import Pipeline
from .server import JsonFormatter, Readiness, serve
from .settings import MemorySettings, PgSettings, SettingsStore, seed
from .store import MemoryStore, PgStore, Store

LOG = logging.getLogger("deformation")
PIPELINE_LOCK = 0x0DEF0114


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
    if env("KALDERA_TOKEN").startswith("dev-") or "-dev@" in env("DEFORMATION_DATABASE_URL"):
        sys.exit("deformation: development credentials refused in production")


def open_store() -> Store:
    """Postgres (migrated or checked), or memory when asked."""
    if env("DEFORMATION_STORE") == "memory":
        return MemoryStore()
    url = env("DEFORMATION_DATABASE_URL")
    if not url:
        sys.exit("deformation: DEFORMATION_DATABASE_URL is required (or DEFORMATION_STORE=memory)")
    import psycopg

    from . import migrate

    for attempt in range(30):
        try:
            with psycopg.connect(url, autocommit=True, connect_timeout=5) as conn:
                if env("DEFORMATION_MIGRATE", "auto") == "auto":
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


def platform_client() -> Any:  # noqa: ANN401 (kaldera.Client)
    """The SDK client acting as the service's own principal, or None without a token."""
    if not env("KALDERA_TOKEN"):
        return None
    from kaldera import Client

    return Client()


def open_settings(store: Store) -> SettingsStore:
    """The volcanoes' networks, seeded from DEFORMATION_SEED on first start."""
    settings: SettingsStore = (
        MemorySettings() if isinstance(store, MemoryStore) else PgSettings(env("DEFORMATION_DATABASE_URL"))
    )
    path = Path(env("DEFORMATION_SEED") or Path(__file__).resolve().parents[3] / "deploy/local/config/deformation.json")
    if seed(settings, path):
        LOG.info("networks seeded", extra={"file": str(path), "volcanoes": sorted(settings.current())})
    return settings


def fleet_for(store: Store, client: Any, pipelines: bool = True) -> Fleet:  # noqa: ANN401
    """Every volcano's engine (and daily jobs), positioned by the registry when it answers."""
    fleet = Fleet(
        open_settings(store),
        lambda net: Engine(net, store),
        (lambda net, engine: pipeline_for(net, store, engine, client)) if pipelines else None,
        client.network if client is not None else None,
    )
    fleet.reload(fetch_registry=True)
    return fleet


def pipeline_for(net: Network, store: Store, engine: Engine, client: Any) -> Pipeline:  # noqa: ANN401
    """The daily jobs, with the PRIDE PPP-AR path when it is configured."""
    mirror = pride = None
    if env("DEFORMATION_PRODUCTS_URL"):
        from .products import ProductMirror

        cache = Path(env("DEFORMATION_PRODUCTS_CACHE", "/var/lib/deformation/products"))
        mirror = ProductMirror(
            env("DEFORMATION_PRODUCTS_URL"), cache, final_url=env("DEFORMATION_PRODUCTS_FINAL_URL") or None
        )
    if env("DEFORMATION_PRIDE_BIN") or env("DEFORMATION_PRIDE_TABLES"):
        from .pride import PrideEngine

        pride = PrideEngine(
            Path(env("DEFORMATION_PRIDE_BIN")).resolve() if env("DEFORMATION_PRIDE_BIN") else None,
            Path(env("DEFORMATION_PRIDE_TABLES")).resolve() if env("DEFORMATION_PRIDE_TABLES") else None,
            Path(env("DEFORMATION_PRIDE_WORK", "/tmp/deformation-pride")),
            antex_dir=Path(env("DEFORMATION_ANTEX_DIR")) if env("DEFORMATION_ANTEX_DIR") else None,
        )
    return Pipeline(
        net,
        store,
        engine,
        source=env("DEFORMATION_SOURCE", "pride"),
        platform=client,
        mirror=mirror,
        pride=pride,
        backfill_days=int(env("DEFORMATION_BACKFILL_DAYS", "30")),
    )


class Exclusive:
    """One pipeline runner among replicas: a Postgres advisory lock held on a connection of its own."""

    def __init__(self, url: str) -> None:
        self.url = url
        self.conn: Any = None

    def acquire(self) -> bool:
        """Whether this process runs the jobs (now)."""
        if not self.url:
            return True
        import psycopg

        try:
            if self.conn is None or self.conn.closed:
                self.conn = psycopg.connect(self.url, autocommit=True, connect_timeout=5)
            row = self.conn.execute("SELECT pg_try_advisory_lock(%s)", (PIPELINE_LOCK,)).fetchone()
            return bool(row and row[0])
        except psycopg.OperationalError:
            self.conn = None
            return False


def cmd_serve(_: argparse.Namespace) -> None:
    """Serve the API and run the daily jobs until SIGTERM."""
    refuse_dev_credentials()
    store = open_store()
    client = platform_client()
    fleet = fleet_for(store, client)
    authz = Authorizer(env("DEFORMATION_IAM_URL", "http://localhost:8091"))
    from .api import Api

    api = Api(fleet, store, fleet.settings)

    def db_ok() -> bool:
        store.ping()
        return True

    ready = Readiness({"database": db_ok, "iam": authz.ready})
    srv = serve(env("DEFORMATION_ADDR", ":8113"), api, authz, ready)
    LOG.info("listening", extra={"addr": env("DEFORMATION_ADDR", ":8113"), "volcanoes": fleet.ids()})

    stop = threading.Event()
    threading.Thread(
        target=fleet.watch, args=(stop, float(env("SETTINGS_INTERVAL", "5"))), name="settings", daemon=True
    ).start()
    if env("DEFORMATION_PIPELINE", "on") != "off":
        excl = Exclusive("" if isinstance(store, MemoryStore) else env("DEFORMATION_DATABASE_URL"))
        every = float(env("DEFORMATION_PIPELINE_EVERY", "900"))

        def jobs() -> None:
            while not stop.is_set():
                if excl.acquire():
                    fleet.reload(fetch_registry=True)
                    for pipe in fleet.pipelines():
                        try:
                            pipe.run_once(stop)
                        except Exception:
                            LOG.exception("pipeline pass failed", extra={"volcano": pipe.net.volcano.id})
                stop.wait(every)

        threading.Thread(target=jobs, name="pipeline", daemon=True).start()

    done = threading.Event()

    def on_signal(signum: int, _frame: object) -> None:
        LOG.info("stopping", extra={"signal": signum})
        ready.stopping = True
        stop.set()
        done.set()

    signal.signal(signal.SIGTERM, on_signal)
    signal.signal(signal.SIGINT, on_signal)
    done.wait()
    time.sleep(float(env("SHUTDOWN_DRAIN_DELAY", "5")))
    srv.shutdown()
    LOG.info("stopped")


def cmd_migrate(_: argparse.Namespace) -> None:
    """Apply pending migrations."""
    os.environ["DEFORMATION_MIGRATE"] = "auto"
    open_store()


def cmd_pipeline(_: argparse.Namespace) -> None:
    """One pass of the daily jobs (for a CronJob, or by hand)."""
    store = open_store()
    fleet = fleet_for(store, platform_client())
    print(json.dumps({p.net.volcano.id: p.run_once().__dict__ for p in fleet.pipelines()}))


def cmd_tilt_day(a: argparse.Namespace) -> None:
    """One tiltmeter's daily mean from the data API, printed (nothing stored)."""
    client = platform_client()
    if client is None:
        sys.exit("KALDERA_TOKEN is required")
    store = open_store()
    nets = [e.net for e in fleet_for(store, client, pipelines=False).all()]
    net, t = next(((n, x) for n in nets for x in n.tilt if x.station == a.station), (None, None))
    if net is None or t is None:
        sys.exit(f"no tiltmeter at {a.station}")
    day = date.fromisoformat(a.day) if a.day else datetime.now(timezone.utc).date()
    pipe = Pipeline(net, MemoryStore(), Engine(net, MemoryStore()), platform=client)
    row = pipe.tilt_day(t, day, "dataapi", 0.0 if a.partial else 0.5)
    print(json.dumps(row.__dict__ if row else None, default=str))


def cmd_mirror(a: argparse.Namespace) -> None:
    """Sync the local product mirror (DEFORMATION_MIRROR_DIR) from the archives."""
    from .mirror import ANTEX_URL, FINAL_URL, RAPID_URL, sync

    root = Path(env("DEFORMATION_MIRROR_DIR", "/var/lib/deformation/mirror"))
    out = sync(
        root,
        datetime.now(timezone.utc).date(),
        a.days,
        env("DEFORMATION_UPSTREAM_RAPID_URL", RAPID_URL),
        env("DEFORMATION_UPSTREAM_FINAL_URL", FINAL_URL),
        env("DEFORMATION_UPSTREAM_ANTEX_URL", ANTEX_URL),
    )
    print(json.dumps(out))


def main() -> None:
    """Parse the command and run it."""
    setup_logging()
    p = argparse.ArgumentParser(prog="deformation")
    sub = p.add_subparsers(dest="cmd")
    sub.add_parser("serve")
    sub.add_parser("migrate")
    sub.add_parser("pipeline")
    td = sub.add_parser("tilt-day")
    td.add_argument("--station", required=True)
    td.add_argument("--day", default="")
    td.add_argument("--partial", action="store_true", help="accept a day with less than half its samples")
    mi = sub.add_parser("mirror")
    mi.add_argument("--days", type=int, default=30)
    a = p.parse_args()
    {
        "serve": cmd_serve,
        "migrate": cmd_migrate,
        "pipeline": cmd_pipeline,
        "tilt-day": cmd_tilt_day,
        "mirror": cmd_mirror,
    }.get(a.cmd or "serve", cmd_serve)(a)
