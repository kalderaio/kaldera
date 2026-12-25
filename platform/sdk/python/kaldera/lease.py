"""Leader election among an application's replicas, with a Kubernetes Lease (coordination.k8s.io/v1).

Every replica does the same work; only the leader performs the side effects that must happen once (posting events,
writing results, publishing streams). The leader renews the Lease every ``renew_s``; a follower takes it over when
the holder has not renewed it for its duration, measured on the follower's own clock from when it last saw the
record change. A leader that cannot renew steps down after ``renew_deadline_s``, before anyone else may take over.
On SIGTERM the leader releases the Lease, and a follower takes over within ``retry_s``.

Environment (``from_env``):
  LEADER_LEASE    the Lease's name; unset: no election, this process always leads (local runs, the demo)
  POD_NAME        this replica's identity (downward API); default the host name
  POD_NAMESPACE   default the service account's namespace
"""

from __future__ import annotations

import json
import logging
import os
import signal
import socket
import ssl
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Callable
from dataclasses import dataclass, replace
from datetime import datetime, timezone
from types import FrameType
from typing import Any, Protocol

__all__ = ["AlwaysLeader", "ConflictError", "KubeStore", "Leader", "Lease", "Record", "from_env"]

LOG = logging.getLogger("kaldera.lease")
SERVICE_ACCOUNT = "/var/run/secrets/kubernetes.io/serviceaccount"
Listener = Callable[[bool], None]


class ConflictError(Exception):
    """Someone else changed the Lease first."""


@dataclass(frozen=True)
class Record:
    """The part of a Lease the election reads and writes."""

    resource_version: str = ""
    holder: str = ""
    duration_s: int = 15
    acquire_time: str = ""
    renew_time: str = ""
    transitions: int = 0


class Store(Protocol):
    """One Lease. get returns None when it does not exist; create and update raise ConflictError."""

    def get(self) -> Record | None: ...
    def create(self, r: Record) -> Record: ...
    def update(self, r: Record) -> Record: ...


class Leader(Protocol):
    """What an application asks of an election: Lease or AlwaysLeader."""

    def is_leader(self) -> bool: ...  # noqa: D102
    def add_listener(self, fn: Listener) -> None: ...  # noqa: D102


def _micro(t: datetime) -> str:
    return t.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%fZ")


class Lease:
    """One replica's part in an election. Start it with start(); ask is_leader() before each side effect."""

    def __init__(
        self,
        store: Store,
        identity: str,
        duration_s: int = 15,
        renew_s: float = 5.0,
        renew_deadline_s: float = 10.0,
        retry_s: float = 2.0,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self.store, self.identity = store, identity
        self.duration_s, self.renew_s, self.retry_s = duration_s, renew_s, retry_s
        self.renew_deadline_s = min(renew_deadline_s, duration_s * 2 / 3)
        self.clock = clock
        self._leader = False
        self._lock = threading.Lock()
        self._listeners: list[Listener] = []
        self._observed: Record | None = None
        self._observed_at = 0.0
        self._renewed_at = 0.0
        self._stop = threading.Event()

    def is_leader(self) -> bool:
        """Whether this replica leads now."""
        return self._leader

    def add_listener(self, fn: Listener) -> None:
        """Call fn(leader) whenever leadership changes, and at once if this replica already leads."""
        self._listeners.append(fn)
        if self._leader:
            fn(True)

    def _set(self, leader: bool) -> None:
        if leader == self._leader:
            return
        self._leader = leader
        LOG.info("leader election: %s %s", self.identity, "leads" if leader else "follows")
        for fn in list(self._listeners):
            try:
                fn(leader)
            except Exception:  # a listener's failure must not stop the election
                LOG.exception("leadership listener failed")

    def _won(self, rec: Record, now: float) -> None:
        self._observed, self._observed_at, self._renewed_at = rec, now, now
        self._set(True)

    def _lapse(self, now: float, err: Exception) -> None:
        if self._leader and now - self._renewed_at >= self.renew_deadline_s:
            LOG.warning("leader election: could not renew (%s); stepping down", err)
            self._set(False)

    def step(self) -> None:
        """One round: create, renew or take over the Lease, or follow."""
        with self._lock:
            now = self.clock()
            stamp = _micro(datetime.now(timezone.utc))
            try:
                rec = self.store.get()
                if rec is None:
                    mine = Record(
                        holder=self.identity, duration_s=self.duration_s, acquire_time=stamp, renew_time=stamp
                    )
                    self._won(self.store.create(mine), now)
                    return
            except (ConflictError, OSError, ValueError) as e:
                self._lapse(now, e)
                return
            if self._observed is None or rec.resource_version != self._observed.resource_version:
                self._observed, self._observed_at = rec, now
            try:
                if rec.holder == self.identity:
                    self._won(self.store.update(replace(rec, renew_time=stamp, duration_s=self.duration_s)), now)
                elif not rec.holder or now - self._observed_at >= rec.duration_s:
                    took = replace(
                        rec,
                        holder=self.identity,
                        acquire_time=stamp,
                        renew_time=stamp,
                        duration_s=self.duration_s,
                        transitions=rec.transitions + 1,
                    )
                    self._won(self.store.update(took), now)
                else:
                    self._set(False)
            except (ConflictError, OSError, ValueError) as e:
                self._lapse(now, e)

    def release(self) -> None:
        """Give the Lease up if this replica holds it, so a follower takes over at its next poll."""
        with self._lock:
            if not self._leader:
                return
            self._set(False)
            try:
                rec = self.store.get()
                if rec is not None and rec.holder == self.identity:
                    now = _micro(datetime.now(timezone.utc))
                    self.store.update(replace(rec, holder="", duration_s=1, renew_time=now))
            except (ConflictError, OSError, ValueError) as e:
                LOG.warning("leader election: release failed (%s); a follower takes over when the lease expires", e)

    def run(self) -> None:
        """Take part until stop(); then release."""
        while not self._stop.is_set():
            self.step()
            self._stop.wait(self.renew_s if self._leader else self.retry_s)
        self.release()

    def stop(self) -> None:
        """End run()."""
        self._stop.set()

    def start(self, handle_sigterm: bool = True) -> Lease:
        """Run the election in a daemon thread. With handle_sigterm (from the main thread), SIGTERM releases the
        Lease and exits, so the next replica takes over at once."""
        threading.Thread(target=self.run, name="lease", daemon=True).start()
        if handle_sigterm and threading.current_thread() is threading.main_thread():

            def on_term(_sig: int, _frame: FrameType | None) -> None:
                self._stop.set()
                self.release()
                sys.exit(0)

            signal.signal(signal.SIGTERM, on_term)
        return self


class AlwaysLeader:
    """No election: the only process leads."""

    def is_leader(self) -> bool:
        """Always true."""
        return True

    def add_listener(self, fn: Listener) -> None:
        """Calls fn(True) at once."""
        fn(True)

    def start(self, handle_sigterm: bool = True) -> AlwaysLeader:
        """Nothing to run."""
        return self

    def release(self) -> None:
        """Nothing to release."""

    def stop(self) -> None:
        """Nothing to stop."""


class KubeStore:
    """A Store on the Kubernetes API server, with the pod's service account (its token re-read on every request)."""

    def __init__(self, namespace: str, name: str, base: str = "", context: ssl.SSLContext | None = None) -> None:
        if not base:
            host, port = os.environ.get("KUBERNETES_SERVICE_HOST", ""), os.environ.get("KUBERNETES_SERVICE_PORT", "")
            if not host or not port:
                raise RuntimeError("lease: not in a Kubernetes pod (KUBERNETES_SERVICE_HOST is unset)")
            base = f"https://[{host}]:{port}" if ":" in host else f"https://{host}:{port}"
            context = ssl.create_default_context(cafile=f"{SERVICE_ACCOUNT}/ca.crt")
        self.base = base.rstrip("/")
        self.namespace, self.name, self.context = namespace, name, context
        self.token: Callable[[], str] = _service_account_token

    def _url(self, named: bool) -> str:
        ns = urllib.parse.quote(self.namespace)
        u = f"{self.base}/apis/coordination.k8s.io/v1/namespaces/{ns}/leases"
        return u + "/" + urllib.parse.quote(self.name) if named else u

    def _do(self, method: str, named: bool, body: dict[str, Any] | None = None) -> Record | None:
        data = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(self._url(named), data=data, method=method)
        req.add_header("Accept", "application/json")
        req.add_header("Authorization", "Bearer " + self.token())
        if data is not None:
            req.add_header("Content-Type", "application/json")
        try:
            with urllib.request.urlopen(req, timeout=5, context=self.context) as r:
                return _record(json.load(r))
        except urllib.error.HTTPError as e:
            if e.code == 404:
                return None
            if e.code == 409:
                raise ConflictError(self.name) from e
            raise

    def _object(self, r: Record) -> dict[str, Any]:
        meta: dict[str, Any] = {"name": self.name, "namespace": self.namespace}
        if r.resource_version:
            meta["resourceVersion"] = r.resource_version
        spec: dict[str, Any] = {
            "holderIdentity": r.holder,
            "leaseDurationSeconds": r.duration_s,
            "leaseTransitions": r.transitions,
        }
        if r.acquire_time:
            spec["acquireTime"] = r.acquire_time
        if r.renew_time:
            spec["renewTime"] = r.renew_time
        return {"apiVersion": "coordination.k8s.io/v1", "kind": "Lease", "metadata": meta, "spec": spec}

    def get(self) -> Record | None:
        """The Lease, or None."""
        return self._do("GET", True)

    def create(self, r: Record) -> Record:
        """Create the Lease; ConflictError if it exists."""
        out = self._do("POST", False, self._object(replace(r, resource_version="")))
        if out is None:
            raise OSError("lease: create returned nothing")
        return out

    def update(self, r: Record) -> Record:
        """Replace the Lease at r's resource version; ConflictError if it changed."""
        out = self._do("PUT", True, self._object(r))
        if out is None:
            raise ConflictError(self.name)
        return out


def _service_account_token() -> str:
    with open(f"{SERVICE_ACCOUNT}/token") as f:
        return f.read().strip()


def _record(o: dict[str, Any]) -> Record:
    spec = o.get("spec") or {}
    return Record(
        resource_version=str((o.get("metadata") or {}).get("resourceVersion", "")),
        holder=spec.get("holderIdentity") or "",
        duration_s=int(spec.get("leaseDurationSeconds") or 15),
        acquire_time=spec.get("acquireTime") or "",
        renew_time=spec.get("renewTime") or "",
        transitions=int(spec.get("leaseTransitions") or 0),
    )


def from_env() -> Lease | AlwaysLeader:
    """The election LEADER_LEASE names, or AlwaysLeader when it is unset. Call start() on the result."""
    name = os.environ.get("LEADER_LEASE", "")
    if not name:
        return AlwaysLeader()
    namespace = os.environ.get("POD_NAMESPACE", "")
    if not namespace:
        with open(f"{SERVICE_ACCOUNT}/namespace") as f:
            namespace = f.read().strip()
    return Lease(KubeStore(namespace, name), os.environ.get("POD_NAME") or socket.gethostname())
