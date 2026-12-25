"""Who may call what: the caller's token and the platform's permission table, decided by IAM.

A service does not hold the signing key. For each request it asks IAM (GET /v1/me/permissions, with the caller's own
token) whether the caller holds the route's permission on a resource, the platform unless the route names another;
IAM verifies the token, applies an app token's declared permissions and asks the authorization model. Answers are
cached for a few seconds per token, permission and resource. Anything but a clear yes is a refusal: an IAM that does
not answer means 503.
"""

from __future__ import annotations

import base64
import hashlib
import json
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Callable
from dataclasses import dataclass

__all__ = ["PLATFORM", "Authorizer", "Caller", "Denied", "Fetch", "claims"]

PLATFORM = "//iam.openkaldera.org/platform"


@dataclass(frozen=True)
class Caller:
    """The principal a request acts for."""

    kind: str  # user, exchange, delegated, service, device
    subject: str
    via: str = ""  # the service acting for the person with a delegated token

    @property
    def actor(self) -> str:
        """How the caller is recorded in created_by and recorded_by: a person's email, else kind:subject."""
        return self.subject if self.kind in ("user", "exchange", "delegated") else f"{self.kind}:{self.subject}"


class Denied(Exception):  # noqa: N818
    """A refusal: 401, 403 or 503."""

    def __init__(self, status: int, message: str) -> None:
        super().__init__(message)
        self.status = status
        self.message = message


Fetch = Callable[[str, str], tuple[int, bytes]]


def _fetch(url: str, token: str) -> tuple[int, bytes]:
    req = urllib.request.Request(url, headers={"Authorization": f"Bearer {token}", "Accept": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=5) as resp:
            return int(resp.status), resp.read()
    except urllib.error.HTTPError as e:
        return int(e.code), e.read()


def claims(token: str) -> dict[str, object]:
    """The token's payload, unverified: read only after IAM accepted the same token."""
    body = token.split(".", 1)[0]
    try:
        out = json.loads(base64.urlsafe_b64decode(body + "=" * (-len(body) % 4)))
    except (ValueError, json.JSONDecodeError):
        return {}
    return out if isinstance(out, dict) else {}


class Authorizer:
    """Checks a caller's permission through IAM, with a short cache; fails closed."""

    def __init__(self, iam_url: str, ttl_s: float = 10.0, fetch: Fetch | None = None) -> None:
        self.iam_url = iam_url.rstrip("/")
        self.ttl_s = ttl_s
        self.fetch = fetch or _fetch
        self._cache: dict[tuple[str, str, str], tuple[float, bool]] = {}
        self._lock = threading.Lock()

    def allow(self, authorization: str | None, permission: str, resource: str = PLATFORM) -> str:
        """The caller's token when allowed on the resource; Denied otherwise."""
        h = (authorization or "").strip()
        if not h.lower().startswith("bearer ") or not h[7:].strip():
            raise Denied(401, "missing bearer token")
        token = h[7:].strip()
        key = (hashlib.sha256(token.encode()).hexdigest(), permission, resource)
        now = time.monotonic()
        with self._lock:
            hit = self._cache.get(key)
        if hit is not None and hit[0] > now:
            allowed = hit[1]
        else:
            allowed = self._ask(token, permission, resource)
            with self._lock:
                if len(self._cache) > 10_000:
                    self._cache.clear()
                self._cache[key] = (now + self.ttl_s, allowed)
        if not allowed:
            raise Denied(403, f"not allowed: needs {permission}")
        return token

    def require(self, authorization: str | None, permission: str, resource: str = PLATFORM) -> Caller:
        """The caller when allowed on the resource; Denied otherwise."""
        c = claims(self.allow(authorization, permission, resource))
        kind, sub = str(c.get("kind", "")), str(c.get("sub", ""))
        if not kind or not sub:
            raise Denied(401, "invalid or expired token")
        return Caller(kind, sub, str(c.get("act", "")) if kind == "delegated" else "")

    def _ask(self, token: str, permission: str, resource: str) -> bool:
        q = urllib.parse.urlencode({"resource": resource, "permission": permission})
        try:
            status, body = self.fetch(f"{self.iam_url}/v1/me/permissions?{q}", token)
        except (OSError, ValueError) as e:
            raise Denied(503, "authorization unavailable") from e
        if status == 401:
            raise Denied(401, "invalid or expired token")
        if status != 200:
            raise Denied(503, "authorization unavailable")
        try:
            results = json.loads(body).get("results") or []
        except (ValueError, AttributeError) as e:
            raise Denied(503, "authorization unavailable") from e
        return any(
            r.get("permission") == permission and r.get("resource") == resource and r.get("allowed") is True
            for r in results
        )

    def ready(self) -> bool:
        """IAM answers its readiness probe."""
        try:
            with urllib.request.urlopen(f"{self.iam_url}/readyz", timeout=3) as r:
                return int(r.status) == 200
        except (OSError, ValueError):
            return False
