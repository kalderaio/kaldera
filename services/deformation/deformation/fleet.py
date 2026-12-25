"""The volcanoes the service processes: one engine and one set of daily jobs per volcano's network, rebuilt when the
settings or the registry's positions change, without a restart."""

from __future__ import annotations

import logging
import threading
import time
from collections.abc import Callable
from typing import Any

from kaldera.service.http import ApiError

from .compute import Engine
from .network import Network, complete, network_of, with_registry
from .pipeline import Pipeline
from .settings import SettingsStore

LOG = logging.getLogger("deformation.fleet")


class Fleet:
    """Engines and pipelines by volcano id."""

    def __init__(
        self,
        settings: SettingsStore,
        make_engine: Callable[[Network], Engine],
        make_pipeline: Callable[[Network, Engine], Pipeline] | None = None,
        registry: Callable[[], dict[str, Any]] | None = None,
    ) -> None:
        self.settings = settings
        self.make_engine, self.make_pipeline, self.registry = make_engine, make_pipeline, registry
        self.engines: dict[str, Engine] = {}
        self.pipes: dict[str, Pipeline] = {}
        self._registry_doc: dict[str, Any] | None = None
        self._stamp = ""
        self._left: dict[str, list[str]] = {}
        self._lock = threading.Lock()

    def networks(self, fetch_registry: bool) -> dict[str, Network]:
        """Every volcano's usable network, with the registry's positions."""
        if fetch_registry and self.registry is not None:
            try:
                self._registry_doc = self.registry()
            except Exception as e:  # the registry may be down; the positions in hand stand
                LOG.warning("registry not read; keeping the positions in hand", extra={"error": str(e)})
        out: dict[str, Network] = {}
        for vid, entry in sorted(self.settings.current().items()):
            assert entry.doc is not None
            net = network_of(vid, entry.doc)
            if self._registry_doc is not None:
                net = with_registry(net, self._registry_doc)
            usable, left = complete(net)
            if left != self._left.get(vid, []):
                LOG.warning("left out for want of a position", extra={"volcano": vid, "left_out": left})
                self._left[vid] = left
            if usable is not None:
                out[vid] = usable
        return out

    def reload(self, fetch_registry: bool = False) -> None:
        """Rebuild from the settings: changed networks are swapped in, new ones started, removed ones dropped."""
        nets = self.networks(fetch_registry)
        with self._lock:
            for vid in list(self.engines):
                if vid not in nets:
                    del self.engines[vid]
                    self.pipes.pop(vid, None)
                    LOG.info("volcano dropped", extra={"volcano": vid})
            for vid, net in nets.items():
                e = self.engines.get(vid)
                if e is None:
                    e = self.engines[vid] = self.make_engine(net)
                    LOG.info("volcano added", extra={"volcano": vid, "stations": len(net.stations)})
                elif e.net != net:
                    e.net = net
                    e.invalidate()
                    LOG.info("network changed", extra={"volcano": vid, "stations": len(net.stations)})
                if self.make_pipeline is not None:
                    p = self.pipes.get(vid)
                    if p is None:
                        self.pipes[vid] = self.make_pipeline(net, e)
                    else:
                        p.net = net

    def watch(self, stop: threading.Event, every_s: float = 5.0, registry_every_s: float = 60.0) -> None:
        """Reload whenever the settings change, and re-read the registry's positions every minute, until stop is set."""
        last_registry = time.monotonic()
        while not stop.wait(every_s):
            try:
                st = self.settings.stamp()
                due = time.monotonic() - last_registry >= registry_every_s
                if st != self._stamp or due:
                    self._stamp = st
                    self.reload(fetch_registry=due)
                    if due:
                        last_registry = time.monotonic()
            except Exception:
                LOG.exception("settings not read; keeping the networks in use")

    def ids(self) -> list[str]:
        """Volcano ids, sorted."""
        with self._lock:
            return sorted(self.engines)

    def get(self, volcano: str | None) -> Engine:
        """The engine of a volcano (default: the first); 404 for an unknown one."""
        with self._lock:
            if volcano:
                e = self.engines.get(volcano)
                if e is None:
                    raise ApiError(404, f"no network for volcano {volcano}")
                return e
            if not self.engines:
                raise ApiError(404, "no volcano has a network yet")
            return self.engines[min(self.engines)]

    def all(self) -> list[Engine]:
        """Every engine."""
        with self._lock:
            return list(self.engines.values())

    def pipelines(self) -> list[Pipeline]:
        """Every volcano's daily jobs."""
        with self._lock:
            return list(self.pipes.values())


class Single:
    """One engine, as a fleet of one (tests, the one-off commands)."""

    def __init__(self, engine: Engine) -> None:
        self.engine = engine

    def ids(self) -> list[str]:
        """The one volcano."""
        return [self.engine.net.volcano.id]

    def get(self, volcano: str | None) -> Engine:
        """The engine; 404 for another volcano."""
        if volcano and volcano != self.engine.net.volcano.id:
            raise ApiError(404, f"no network for volcano {volcano}")
        return self.engine

    def all(self) -> list[Engine]:
        """The engine."""
        return [self.engine]
