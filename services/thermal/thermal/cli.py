"""Command line: serve (the API, the camera collector, alarm records, the optional FIRMS fetcher), migrate, import
hotspot and InSAR files from a shell (for bulk loads at an air-gapped site), or write synthetic sample files.

Environment:
  THERMAL_ADDR              listen address (default :8125)
  THERMAL_DATABASE_URL      Postgres; THERMAL_STORE=memory keeps everything in memory instead (tests, trials)
  THERMAL_MIGRATE           auto (migrate at start, development) or check (refuse to start while pending)
  THERMAL_IAM_URL           IAM, which decides every caller's permissions (default http://localhost:8091)
  THERMAL_SEED              settings written on first start, when the database holds none
                            (default deploy/local/config/thermal.json; a missing file seeds nothing)
  THERMAL_POLL_EVERY        seconds between camera passes (30); THERMAL_BACKFILL_HOURS on first sight of a camera (6)
  THERMAL_MAX_UPLOAD_MB     largest hotspot or InSAR upload (512)
  THERMAL_OBJECTS=memory    keeps rasters in memory (trials); otherwise S3_ENDPOINT, S3_BUCKET (default thermal),
                            S3_ACCESS_KEY, S3_SECRET_KEY or S3_SECRET_KEY_FILE, S3_REGION, S3_TLS, S3_CA_FILE
  THERMAL_FIRMS_FETCH=on    the online FIRMS fetcher (off by default; sites are air-gapped), with
                            THERMAL_FIRMS_KEY_FILE (the MAP key), THERMAL_FIRMS_URL, THERMAL_FIRMS_SOURCES (comma
                            separated), THERMAL_FIRMS_EVERY seconds (10800) and THERMAL_FIRMS_DAYS (2)
  KALDERA_TOKEN, KALDERA_DATA_URL, KALDERA_REGISTRY_URL  the service's own token (service:thermal: viewer of
                            the platform) and the platform it reads
  LEADER_LEASE, POD_NAME    leader election among replicas: only the leader processes frames, records alarms and
                            fetches; every replica serves the API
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
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from .objstore import MemoryObjects, Objects, S3Objects
from .server import JsonFormatter, Readiness, serve
from .settings import CAMERA, KINDS, VOLCANO, Invalid, validate
from .store import MemoryStore, PgStore, Store

LOG = logging.getLogger("thermal")
SEED_KIND = "thermal.settings"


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
    if env("KALDERA_TOKEN").startswith("dev-") or "-dev@" in env("THERMAL_DATABASE_URL"):
        sys.exit("thermal: development credentials refused in production")


def open_store() -> Store:
    """Postgres (migrated or checked), or memory when asked."""
    if env("THERMAL_STORE") == "memory":
        return MemoryStore()
    url = env("THERMAL_DATABASE_URL")
    if not url:
        sys.exit("thermal: THERMAL_DATABASE_URL is required (or THERMAL_STORE=memory)")
    import psycopg

    from . import migrate

    for attempt in range(30):
        try:
            with psycopg.connect(url, autocommit=True, connect_timeout=5) as conn:
                if env("THERMAL_MIGRATE", "auto") == "auto":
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


def open_objects() -> Objects:
    """The object store for rasters."""
    if env("THERMAL_OBJECTS") == "memory":
        return MemoryObjects()
    try:
        return S3Objects.from_env("thermal")
    except Exception as e:  # missing or refused configuration
        sys.exit(f"thermal: {e}")


def client() -> Any:  # noqa: ANN401 (kaldera.Client)
    """The SDK client as the service's own principal."""
    if not env("KALDERA_TOKEN"):
        sys.exit("thermal: KALDERA_TOKEN is required")
    from kaldera import Client

    return Client()


def seed(store: Store, path: Path) -> bool:
    """Write the settings file at path when the store holds no document (first start)."""
    if not path.is_file() or any(store.settings_current(k) for k in KINDS):
        return False
    ex = json.loads(path.read_text())
    if ex.get("kind") != SEED_KIND:
        raise Invalid(f"{path} holds {ex.get('kind')!r}, not {SEED_KIND!r}")
    for kind, key in ((VOLCANO, "volcanoes"), (CAMERA, "cameras")):
        for scope, doc in sorted((ex.get(key) or {}).items()):
            store.settings_write(kind, scope, 0, validate(kind, scope, doc), "seed", f"first start, from {path.name}")
    return True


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
    from kaldera.lease import from_env

    from . import alarms
    from .api import Api
    from .authz import Authorizer
    from .cameras import Collector, World
    from .hotspots import SOURCES, Fetcher

    refuse_dev_credentials()
    store = open_store()
    objects = open_objects()
    c = client()
    path = Path(env("THERMAL_SEED") or Path(__file__).resolve().parents[3] / "deploy/local/config/thermal.json")
    if seed(store, path):
        LOG.info("settings seeded", extra={"file": str(path)})
    world = World(store, c)
    fetcher = None
    if env("THERMAL_FIRMS_FETCH") == "on":
        key_file = env("THERMAL_FIRMS_KEY_FILE")
        if not key_file:
            sys.exit("thermal: THERMAL_FIRMS_FETCH=on needs THERMAL_FIRMS_KEY_FILE")
        key = Path(key_file).read_text().strip()
        fetcher = Fetcher(
            store,
            world,
            key,
            env("THERMAL_FIRMS_URL") or "https://firms.modaps.eosdis.nasa.gov/api/area/csv",
            tuple(s for s in env("THERMAL_FIRMS_SOURCES", ",".join(SOURCES)).split(",") if s),
            int(env("THERMAL_FIRMS_DAYS", "2")),
        )
    api = Api(store, world, objects, fetcher)
    authz = Authorizer(env("THERMAL_IAM_URL", "http://localhost:8091"))

    def db_ok() -> bool:
        store.ping()
        return True

    ready = Readiness(
        {"database": db_ok, "iam": authz.ready, "objects": objects.ready, "registry": lambda: world.read_at is not None}
    )
    addr = env("THERMAL_ADDR", ":8125")
    srv = serve(addr, api, authz, ready, int(float(env("THERMAL_MAX_UPLOAD_MB", "512")) * (1 << 20)))
    LOG.info("listening", extra={"addr": addr, "firms_fetch": fetcher is not None})
    leader = from_env().start()
    stop = threading.Event()
    every(stop, 60, world.refresh, "registry")
    collector = Collector(world, store, c, backfill_h=float(env("THERMAL_BACKFILL_HOURS", "6")))

    def frames() -> None:
        if leader.is_leader() and world.read_at is not None:
            done = collector.run_once(stop)
            if any(done.values()):
                LOG.info("frames processed", extra={"cameras": {k: v for k, v in done.items() if v}})

    every(stop, float(env("THERMAL_POLL_EVERY", "30")), frames, "cameras")

    def record() -> None:
        if leader.is_leader() and world.read_at is not None:
            alarms.record(store, world, datetime.now(timezone.utc))

    every(stop, 60, record, "alarms")
    if fetcher is not None:
        f = fetcher

        def fetch() -> None:
            if leader.is_leader() and world.read_at is not None:
                f.run_once()

        every(stop, float(env("THERMAL_FIRMS_EVERY", "10800")), fetch, "firms")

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
    os.environ["THERMAL_MIGRATE"] = "auto"
    open_store()


def cmd_import_hotspots(a: argparse.Namespace) -> None:
    """Import a FIRMS CSV file, printing the summary."""
    from .cameras import World
    from .hotspots import import_csv

    store = open_store()
    world = World(store, client())
    world.refresh()
    text = Path(a.file).read_text(encoding="utf-8-sig")
    out = import_csv(store, world, text, Path(a.file).name, "file", "cli", a.dry_run)
    print(json.dumps(out, default=str))


def cmd_import_insar(a: argparse.Namespace) -> None:
    """Import a GeoTIFF or ZIP of GeoTIFFs as one dataset, printing it."""
    from . import insar

    store = open_store()
    meta = {
        "volcano": a.volcano,
        "title": a.title,
        "kind": a.kind,
        "unit": a.unit,
        "direction": a.direction,
        "heading_deg": a.heading,
        "incidence_deg": a.incidence,
        "date": date.fromisoformat(a.date) if a.date else None,
        "notes": a.notes,
    }
    ds, epochs = insar.import_files(store, open_objects(), Path(a.file).name, Path(a.file).read_bytes(), meta, "cli")
    print(json.dumps({"id": ds.id, "epochs": len(epochs)}))


def cmd_samples(a: argparse.Namespace) -> None:
    """Write synthetic sample files around a position: hotspots.csv and insar.zip."""
    from . import samples

    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    now = datetime.now(timezone.utc)
    (out / "hotspots.csv").write_text(samples.firms_csv(a.lon, a.lat, now), encoding="utf-8")
    (out / "insar.zip").write_bytes(samples.insar_zip(a.lon, a.lat, (now - timedelta(days=96)).date()))
    print(json.dumps({"hotspots": str(out / "hotspots.csv"), "insar": str(out / "insar.zip")}))


def main() -> None:
    """Parse the command and run it."""
    setup_logging()
    p = argparse.ArgumentParser(prog="thermal")
    sub = p.add_subparsers(dest="cmd")
    sub.add_parser("serve")
    sub.add_parser("migrate")
    ih = sub.add_parser("import-hotspots")
    ih.add_argument("file")
    ih.add_argument("--dry-run", action="store_true")
    ii = sub.add_parser("import-insar")
    ii.add_argument("file")
    ii.add_argument("--volcano", required=True)
    ii.add_argument("--title", default="")
    ii.add_argument("--kind", default="displacement")
    ii.add_argument("--unit", default="mm")
    ii.add_argument("--direction", default="")
    ii.add_argument("--heading", type=float, default=None)
    ii.add_argument("--incidence", type=float, default=None)
    ii.add_argument("--date", default="")
    ii.add_argument("--notes", default="")
    sp = sub.add_parser("samples")
    sp.add_argument("--lon", type=float, required=True)
    sp.add_argument("--lat", type=float, required=True)
    sp.add_argument("--out", required=True)
    a = p.parse_args()
    {
        "serve": cmd_serve,
        "migrate": cmd_migrate,
        "import-hotspots": cmd_import_hotspots,
        "import-insar": cmd_import_insar,
        "samples": cmd_samples,
    }.get(a.cmd or "serve", cmd_serve)(a)
