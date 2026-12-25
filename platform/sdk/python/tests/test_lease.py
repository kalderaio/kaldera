"""Tests of kaldera.lease: one leader at a time, fast hand-over on release, the Kubernetes API store, and
follow_catalogue working only on the leader."""

from __future__ import annotations

import json
import threading
from collections.abc import Iterator
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any

import pytest

from kaldera import Event, lease, runtime


class MemStore:
    """One Lease in memory; down holds the identities cut off from it."""

    def __init__(self) -> None:
        self.rec: lease.Record | None = None
        self.rv = 0
        self.down: set[str] = set()

    def view(self, identity: str) -> View:
        return View(self, identity)


class View:
    def __init__(self, s: MemStore, identity: str) -> None:
        self.s, self.identity = s, identity

    def _check(self) -> None:
        if self.identity in self.s.down:
            raise OSError("unreachable")

    def get(self) -> lease.Record | None:
        self._check()
        return self.s.rec

    def create(self, r: lease.Record) -> lease.Record:
        self._check()
        if self.s.rec is not None:
            raise lease.ConflictError("exists")
        self.s.rv += 1
        self.s.rec = lease.Record(**{**r.__dict__, "resource_version": str(self.s.rv)})
        return self.s.rec

    def update(self, r: lease.Record) -> lease.Record:
        self._check()
        if self.s.rec is None or self.s.rec.resource_version != r.resource_version:
            raise lease.ConflictError("stale")
        self.s.rv += 1
        self.s.rec = lease.Record(**{**r.__dict__, "resource_version": str(self.s.rv)})
        return self.s.rec


class Clock:
    def __init__(self) -> None:
        self.t = 1000.0

    def __call__(self) -> float:
        return self.t


def pair() -> tuple[MemStore, Clock, lease.Lease, lease.Lease]:
    s, c = MemStore(), Clock()
    return s, c, lease.Lease(s.view("a"), "a", clock=c), lease.Lease(s.view("b"), "b", clock=c)


def advance(c: Clock, seconds: int, *alive: lease.Lease) -> None:
    for _ in range(seconds):
        for e in alive:
            e.step()
        assert sum(e.is_leader() for e in alive) <= 1, f"two leaders at {c.t}"
        c.t += 1


def test_one_leader_keeps_leading() -> None:
    _, c, a, b = pair()
    advance(c, 60, a, b)
    assert a.is_leader() and not b.is_leader()


def test_release_hands_over_at_the_next_poll() -> None:
    _, c, a, b = pair()
    advance(c, 5, a, b)
    a.release()
    assert not a.is_leader()
    b.step()
    assert b.is_leader()


def test_takes_over_a_dead_leader_only_after_the_duration() -> None:
    _, c, a, b = pair()
    advance(c, 5, a, b)
    advance(c, 14, b)
    assert not b.is_leader()
    advance(c, 3, b)
    assert b.is_leader()


def test_cut_off_leader_steps_down_before_another_leads() -> None:
    s, c, a, b = pair()
    advance(c, 5, a, b)
    s.down.add("a")
    advance(c, 30, a, b)
    assert not a.is_leader() and b.is_leader()


def test_listeners() -> None:
    _, c, a, b = pair()
    seen: list[bool] = []
    advance(c, 1, a, b)
    a.add_listener(seen.append)  # already leading: told at once
    a.release()
    assert seen == [True, False]
    told: list[bool] = []
    lease.AlwaysLeader().add_listener(told.append)
    assert told == [True]


def test_from_env_without_a_lease_always_leads(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("LEADER_LEASE", raising=False)
    assert isinstance(lease.from_env(), lease.AlwaysLeader)


def test_kube_store() -> None:
    state: dict[str, Any] = {"obj": None, "rv": 0}

    class Handler(BaseHTTPRequestHandler):
        def _reply(self, code: int, body: Any = None) -> None:
            self.send_response(code)
            self.end_headers()
            if body is not None:
                self.wfile.write(json.dumps(body).encode())

        def _body(self) -> dict[str, Any]:
            n = int(self.headers.get("Content-Length") or 0)
            out: dict[str, Any] = json.loads(self.rfile.read(n))
            return out

        def do_GET(self) -> None:
            assert self.headers["Authorization"] == "Bearer tok"
            assert self.path == "/apis/coordination.k8s.io/v1/namespaces/ns/leases/det"
            self._reply(404) if state["obj"] is None else self._reply(200, state["obj"])

        def do_POST(self) -> None:
            assert self.path == "/apis/coordination.k8s.io/v1/namespaces/ns/leases"
            if state["obj"] is not None:
                return self._reply(409)
            self._store(self._body())
            return None

        def do_PUT(self) -> None:
            body = self._body()
            if (
                state["obj"] is None
                or body["metadata"].get("resourceVersion") != state["obj"]["metadata"]["resourceVersion"]
            ):
                return self._reply(409)
            self._store(body)
            return None

        def _store(self, body: dict[str, Any]) -> None:
            state["rv"] += 1
            body["metadata"]["resourceVersion"] = str(state["rv"])
            state["obj"] = body
            self._reply(200, body)

        def log_message(self, *args: object) -> None:
            pass

    srv = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    try:
        k = lease.KubeStore("ns", "det", base=f"http://127.0.0.1:{srv.server_address[1]}")
        k.token = lambda: "tok"
        assert k.get() is None
        e = lease.Lease(k, "pod-a")
        e.step()
        assert e.is_leader() and state["obj"]["spec"]["holderIdentity"] == "pod-a"
        with pytest.raises(lease.ConflictError):
            k.create(lease.Record(holder="pod-b"))
        e.release()
        assert state["obj"]["spec"]["holderIdentity"] == ""
        other = lease.Lease(k, "pod-b")
        other.step()
        assert other.is_leader()
    finally:
        srv.shutdown()


class StopLoopError(Exception):
    pass


class Stream:
    """The catalogue's change stream, the same for every replica: each round delivers one change, then drops."""

    def __init__(self) -> None:
        self.rounds = 0

    def event_changes(self, catalogue: str = "main") -> Iterator[tuple[str, Event]]:
        self.rounds += 1
        yield "create", {"id": f"e{self.rounds}"}
        raise OSError("connection lost")


def test_follow_catalogue_only_the_leader_works(monkeypatch: pytest.MonkeyPatch) -> None:
    """Two replicas follow the same changes; each change is handled once, by whichever leads."""
    s, _, a, b = pair()
    a.step()
    b.step()
    handled: list[str] = []
    backfills: list[tuple[str, float]] = []

    def replica(name: str, el: lease.Lease) -> None:
        sleeps = [0]

        def sleep(_s: float) -> None:
            sleeps[0] += 1
            if sleeps[0] == 2:
                raise StopLoopError

        monkeypatch.setattr("kaldera.runtime.time.sleep", sleep)

        def backfill(start: datetime, end: datetime) -> None:
            backfills.append((name, (end - start).total_seconds() / 3600))

        with pytest.raises(StopLoopError):
            runtime.follow_catalogue(
                Stream(),  # type: ignore[arg-type]
                lambda _action, ev: handled.append(f"{name}:{ev['id']}"),
                backfill,
                backfill_hours=24,
                leader=el,
            )

    replica("a", a)
    replica("b", b)
    assert handled == ["a:e1", "a:e2"]  # b followed the same stream but did nothing
    assert [x for x in backfills if x[0] == "b"] == []
    assert ("a", 2.0) in backfills  # after its disconnection, the leader caught up on the last hour

    # a goes away; b takes over and catches up on the full window at once, as its first election.
    a.release()
    done = threading.Event()
    b.add_listener(lambda v: done.set() if v else None)
    b.step()
    assert b.is_leader() and done.wait(1)
    for _ in range(100):
        if ("b", 25.0) in backfills:
            break
        threading.Event().wait(0.01)
    assert ("b", 25.0) in backfills
    assert s.rec is not None and s.rec.holder == "b"
