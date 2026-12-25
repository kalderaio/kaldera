"""Command line: serve (the API, array processing, camera processing, linking, alarms), migrate, or seed.

Environment:
  INFRASOUND_ADDR             listen address (default :8126)
  INFRASOUND_DATABASE_URL     Postgres; INFRASOUND_STORE=memory keeps everything in memory instead (tests, trials)
  INFRASOUND_MIGRATE          auto (migrate at start, development) or check (refuse to start while pending)
  INFRASOUND_IAM_URL          IAM, which decides every caller's permissions (default http://localhost:8091)
  INFRASOUND_SOURCE           platform (FDSN, the default) or simulation (synthetic arrays, flagged as simulated)
  INFRASOUND_SEED             an export of the arrays (and "cameras") written on first start, when there are none
  INFRASOUND_EVERY            seconds between array passes (30); INFRASOUND_CAMERAS_EVERY between camera passes (60)
  INFRASOUND_RETENTION_DAYS   how long sliding windows are kept (30); detections and series are kept
  KALDERA_TOKEN, KALDERA_FDSN_URL, KALDERA_EVENTS_URL, KALDERA_DATA_URL, KALDERA_REGISTRY_URL  the
                              service's own token (service:infrasound: viewer of the platform, analyst in main) and
                              the platform it reads and posts to
  LEADER_LEASE, POD_NAME      leader election among replicas (kaldera.lease): only the leader processes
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
from pathlib import Path
from typing import Any

from .server import JsonFormatter, Readiness, serve
from .settings import MemorySettings, PgSettings, SettingsStore, configs, seed
from .store import MemoryStore, PgStore, Store

LOG = logging.getLogger("infrasound")
UTC = timezone.utc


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
    if env("KALDERA_TOKEN").startswith("dev-") or "-dev@" in env("INFRASOUND_DATABASE_URL"):
        sys.exit("infrasound: development credentials refused in production")
    if env("INFRASOUND_SOURCE") == "simulation":
        sys.exit("infrasound: the simulation is refused in production")


def open_stores() -> tuple[Store, SettingsStore]:
    """Postgres (migrated or checked), or memory when asked."""
    if env("INFRASOUND_STORE") == "memory":
        return MemoryStore(), MemorySettings()
    url = env("INFRASOUND_DATABASE_URL")
    if not url:
        sys.exit("infrasound: INFRASOUND_DATABASE_URL is required (or INFRASOUND_STORE=memory)")
    import psycopg

    from . import migrate

    for attempt in range(30):
        try:
            with psycopg.connect(url, autocommit=True, connect_timeout=5) as conn:
                if env("INFRASOUND_MIGRATE", "auto") == "auto":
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
    return PgStore(url), PgSettings(url)


def seed_all(store: Store, settings: SettingsStore) -> None:
    """The arrays and cameras of INFRASOUND_SEED, each when none exist yet."""
    from .cameras import Invalid as CameraInvalid
    from .cameras import parse
    from .settings import Conflict as SettingsConflict
    from .store import Conflict

    path = Path(env("INFRASOUND_SEED")) if env("INFRASOUND_SEED") else None
    if path is None or not path.is_file():
        return
    try:
        if seed(settings, path):
            LOG.info("arrays seeded", extra={"file": str(path), "volcanoes": sorted(settings.current())})
    except SettingsConflict:
        pass
    if store.cameras():
        return
    for c in json.loads(path.read_text()).get("cameras") or []:
        try:
            store.put_camera(parse(c["sid"], {k: v for k, v in c.items() if k != "sid"}), 0, "seed")
            LOG.info("camera seeded", extra={"sid": c["sid"]})
        except (Conflict, CameraInvalid, KeyError) as e:
            LOG.warning("camera not seeded: %s", e)


def client() -> Any:  # noqa: ANN401 (kaldera.Client)
    """The SDK client as the service's own principal."""
    if not env("KALDERA_TOKEN"):
        sys.exit("infrasound: KALDERA_TOKEN is required")
    from kaldera import Client

    return Client()


class Cached:
    """A value re-read at most every ttl seconds; a failed read keeps the last one."""

    def __init__(self, fetch: Callable[[], Any], ttl_s: float) -> None:
        self.fetch, self.ttl_s = fetch, ttl_s
        self._v: Any = None
        self._at = -1e9
        self._lock = threading.Lock()

    def get(self) -> Any:  # noqa: ANN401
        """The value."""
        with self._lock:
            if time.monotonic() - self._at < self.ttl_s:
                return self._v
        try:
            v = self.fetch()
        except Exception as e:  # the owning service may be down; what was read stands
            LOG.warning("read failed; keeping the last value: %s", e)
            with self._lock:
                self._at = time.monotonic() - self.ttl_s + 30
                return self._v
        with self._lock:
            self._v, self._at = v, time.monotonic()
        return v


def vents_of(network: dict[str, Any]) -> dict[str, tuple[float, float]]:
    """Each registry volcano's position."""
    out = {}
    for v in network.get("volcanoes") or []:
        p = v.get("placement") or {}
        if p.get("kind") == "geo" and "lon" in p and "lat" in p:
            out[str(v["id"])] = (float(p["lon"]), float(p["lat"]))
    return out


def every(stop: threading.Event, seconds: float, fn: Callable[[], None], name: str) -> None:
    """Call fn every seconds until stop, logging failures."""

    def loop() -> None:
        while not stop.is_set():
            try:
                fn()
            except Exception:
                LOG.exception("%s failed", name)
            stop.wait(seconds)

    threading.Thread(target=loop, name=name, daemon=True).start()


def cmd_serve(_: argparse.Namespace) -> None:
    """Serve until SIGTERM."""
    from kaldera import PlatformError
    from kaldera.lease import from_env
    from kaldera.settings import VolcanoSettings

    from .api import Api
    from .authz import Authorizer
    from .catalogue import CatalogueReporter
    from .pipeline import ArrayProcessor, CameraProcessor, link
    from .source import PlatformImages, PlatformWaves, SimulatedWaves

    refuse_dev_credentials()
    store, settings = open_stores()
    seed_all(store, settings)
    c = client()
    vols = VolcanoSettings(c)
    network = Cached(lambda: vents_of(c.network()), 600)
    streams = Cached(
        lambda: [
            {"sid": s.sid, "station": s.station, "sensor": s.sensor, "format": s.format}
            for s in c.segment_streams(["image"])
        ],
        60,
    )
    waves = SimulatedWaves() if env("INFRASOUND_SOURCE") == "simulation" else PlatformWaves(c)
    arrays = ArrayProcessor(store, waves, lambda vid: (network.get() or {}).get(vid), CatalogueReporter(c))
    cams = CameraProcessor(store, PlatformImages(c))

    def seismic(vid: str, rtype: str, start: datetime, end: datetime) -> list[datetime] | None:
        try:
            evs = c.list_events(vid, start, end, types=[rtype])
        except (PlatformError, OSError, ValueError) as e:
            LOG.warning("seismic rockfalls not read: %s", e)
            return None
        return [datetime.fromisoformat(str(e["time"]).replace("Z", "+00:00")) for e in evs]

    api = Api(store, settings, arrays, cams, vols.all, streams.get, seismic)
    authz = Authorizer(env("INFRASOUND_IAM_URL", "http://localhost:8091"))

    def db_ok() -> bool:
        store.ping()
        return True

    ready = Readiness({"database": db_ok, "iam": authz.ready, "settings": lambda: vols.loaded})
    addr = env("INFRASOUND_ADDR", ":8126")
    srv = serve(addr, api, authz, ready)
    LOG.info("listening", extra={"addr": addr, "source": "simulation" if waves.simulated else "platform"})
    leader = from_env().start()
    vols.start()
    stop = threading.Event()

    def run_arrays() -> None:
        if leader.is_leader():
            n = arrays.run(configs(settings), datetime.now(UTC))
            if n:
                LOG.info("array pass: %d detections", n)

    def run_cameras() -> None:
        if not leader.is_leader():
            return
        now = datetime.now(UTC)
        cams.run(now)

        def events(vid: str, s: datetime, e: datetime) -> list[dict[str, Any]]:
            out: list[dict[str, Any]] = c.list_events(vid, s, e)
            return out

        link(store, store.cameras(), events, now)

    def purge() -> None:
        if leader.is_leader():
            days = float(env("INFRASOUND_RETENTION_DAYS", "30"))
            store.purge(datetime.now(UTC) - timedelta(days=days))

    every(stop, float(env("INFRASOUND_EVERY", "30")), run_arrays, "arrays")
    every(stop, float(env("INFRASOUND_CAMERAS_EVERY", "60")), run_cameras, "cameras")
    every(stop, 3600, purge, "purge")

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
    os.environ["INFRASOUND_MIGRATE"] = "auto"
    open_stores()


def cmd_seed(_: argparse.Namespace) -> None:
    """Write INFRASOUND_SEED's arrays and cameras when there are none."""
    store, settings = open_stores()
    seed_all(store, settings)
    print(json.dumps({"volcanoes": sorted(settings.current()), "cameras": [c.sid for c in store.cameras()]}))


def main() -> None:
    """Parse the command and run it."""
    setup_logging()
    p = argparse.ArgumentParser(prog="infrasound")
    sub = p.add_subparsers(dest="cmd")
    sub.add_parser("serve")
    sub.add_parser("migrate")
    sub.add_parser("seed")
    a = p.parse_args()
    {"serve": cmd_serve, "migrate": cmd_migrate, "seed": cmd_seed}.get(a.cmd or "serve", cmd_serve)(a)
