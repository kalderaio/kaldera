"""The platform's audit trail: every change a service makes for a caller, sent to IAM, which keeps it.

AUDIT_URL is IAM's base URL; without it changes are only logged. AUDIT_TOKEN_FILE holds the token of
service:audit-writer. The server records changes by itself (kaldera.service.http)."""

from __future__ import annotations

import atexit
import http.client
import json
import logging
import os
import re
import secrets
import threading
import urllib.error
import urllib.request
from collections import deque
from collections.abc import Callable
from datetime import datetime, timezone
from typing import Any, NamedTuple

from .actions_gen import ACTIONS
from .authz import Caller

__all__ = ["Rule", "Sender", "record", "rule"]

log = logging.getLogger("kaldera.audit")

CHANGES = ("POST", "PUT", "PATCH", "DELETE")
MAX_QUEUE = 20000
MAX_BATCH = 200


# The action of a route that is not in the contracts; the detail then names the route.
UNLISTED = "other.change"


class Refused(Exception):  # noqa: N818
    """IAM will never take these entries."""


def _post(url: str, token: str, body: bytes) -> None:
    req = urllib.request.Request(
        url, data=body, method="POST", headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"}
    )
    try:
        with urllib.request.urlopen(req, timeout=10):
            pass
    except urllib.error.HTTPError as e:
        if e.code in (400, 413):
            raise Refused(e.read(500).decode(errors="replace")) from e
        raise


class Sender:
    """Queues entries in memory and sends them to IAM in the background, trying again while IAM is away. An entry it
    cannot keep is written to the log in full."""

    def __init__(self, url: str, token_file: str, post: Callable[[str, str, bytes], None] = _post) -> None:
        self.url = url.rstrip("/") + "/v1/audit/entries"
        self.token_file = token_file
        self.post = post
        self.queue: deque[dict[str, Any]] = deque()
        self.wake = threading.Event()
        self.sending = threading.Lock()
        self.failing = False

    def start(self) -> Sender:
        """Send in the background until the process ends, then once more."""
        threading.Thread(target=self._run, name="audit", daemon=True).start()
        atexit.register(self.close)
        return self

    def add(self, entry: dict[str, Any]) -> None:
        """Queue an entry; never blocks a request."""
        if len(self.queue) >= MAX_QUEUE:
            self._lost("the queue is full", [entry])
            return
        self.queue.append(entry)
        self.wake.set()

    def flush(self) -> bool:
        """Send what is queued; False when IAM did not take it yet."""
        with self.sending:
            while self.queue:
                batch = [self.queue[i] for i in range(min(len(self.queue), MAX_BATCH))]
                try:
                    with open(self.token_file, encoding="utf-8") as f:
                        token = f.read().strip()
                    self.post(self.url, token, json.dumps({"entries": batch}).encode())
                except Refused as e:
                    self._lost(f"IAM refused it: {e}", batch)
                except (OSError, http.client.HTTPException) as e:
                    if not self.failing:
                        log.warning("entries wait in memory until IAM takes them: %s", e)
                    self.failing = True
                    return False
                for _ in batch:
                    self.queue.popleft()
        self.failing = False
        return True

    def close(self) -> None:
        """Send what is left, and log what cannot be sent."""
        if not self.flush():
            self._lost("the service stopped", list(self.queue))
            self.queue.clear()

    def _run(self) -> None:
        wait = 2.0
        while True:
            self.wake.wait()
            self.wake.clear()
            while not self.flush():
                threading.Event().wait(wait)
                wait = min(wait * 2, 30.0)
            wait = 2.0

    def _lost(self, why: str, entries: list[dict[str, Any]]) -> None:
        for e in entries:
            log.error("an entry did not reach the audit trail: %s", why, extra={"audit": True, "entry": json.dumps(e)})


_sender: Sender | None = None
_lock = threading.Lock()


def _from_env() -> Sender | None:
    global _sender
    url = os.environ.get("AUDIT_URL", "").strip()
    if not url:
        return None
    with _lock:
        if _sender is None:
            _sender = Sender(url, os.environ.get("AUDIT_TOKEN_FILE", "")).start()
    return _sender


class Rule(NamedTuple):
    """What a route's change is called, and what is left out: "none" for all of it, "people" for a service's calls."""

    action: str
    skip: str = ""


def rule(service: str, method: str, pattern: str) -> Rule:
    """A route's rule in contracts/openapi."""
    route = re.sub(r"\{\w+\}", "{}", pattern)
    return Rule(*ACTIONS.get(f"{service} {method} {route}", (UNLISTED, "")))


def record(service: str, caller: Caller | None, method: str, path: str, status: int, rule: Rule) -> None:
    """Record a change that was made. Reads, refusals and devices are not recorded."""
    if method not in CHANGES or status >= 400 or caller is None or not caller.subject or caller.kind == "device":
        return
    kind = "service" if caller.kind == "service" else "user"
    if rule.skip == "none" or (rule.skip == "people" and kind != "user"):
        return
    entry: dict[str, Any] = {
        "id": secrets.token_hex(16),
        "at": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
        "service": service,
        "actor": f"{kind}:{caller.subject}",
        "action": rule.action,
        "target": path,
    }
    if rule.action == UNLISTED:
        entry["detail"] = f"{method} {path}"
    if caller.via:
        entry["via"] = caller.via
    log.info("%s: %s", service, rule.action, extra={"audit": True, "actor": entry["actor"], "target": path})
    sender = _from_env()
    if sender is not None:
        sender.add(entry)
