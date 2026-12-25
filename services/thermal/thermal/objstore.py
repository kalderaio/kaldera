"""The platform's S3 object store (Ceph RGW in production, SeaweedFS locally), path-style with AWS Signature V4, and
an in-memory stand-in for tests. The service keeps InSAR rasters here, in a bucket of its own."""

from __future__ import annotations

import datetime as dt
import hashlib
import hmac
import os
import ssl
import threading
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass, field
from typing import Protocol


class ObjectError(Exception):
    """An object store failure."""


class NotFound(ObjectError):
    """No such object."""


class Objects(Protocol):
    """Where rasters are kept."""

    def put(self, key: str, data: bytes, content_type: str = "application/octet-stream") -> None:
        """Store an object."""

    def get(self, key: str) -> bytes:
        """Read an object; NotFound when absent."""

    def delete(self, key: str) -> None:
        """Remove an object (absent is fine)."""

    def ready(self) -> bool:
        """Whether the store answers."""


@dataclass
class MemoryObjects:
    """Objects in memory."""

    data: dict[str, bytes] = field(default_factory=dict)
    _lock: threading.Lock = field(default_factory=threading.Lock)

    def put(self, key: str, data: bytes, content_type: str = "application/octet-stream") -> None:
        """Store an object."""
        with self._lock:
            self.data[key] = bytes(data)

    def get(self, key: str) -> bytes:
        """Read an object."""
        with self._lock:
            if key not in self.data:
                raise NotFound(key)
            return self.data[key]

    def delete(self, key: str) -> None:
        """Remove an object."""
        with self._lock:
            self.data.pop(key, None)

    def ready(self) -> bool:
        """Always."""
        return True


def _sign(key: bytes, msg: str) -> bytes:
    return hmac.new(key, msg.encode(), hashlib.sha256).digest()


class S3Objects:
    """One bucket on an S3-compatible store."""

    def __init__(
        self,
        endpoint: str,
        bucket: str,
        access_key: str,
        secret_key: str,
        region: str = "us-east-1",
        tls: bool = False,
        ca_file: str = "",
        timeout: float = 60.0,
    ) -> None:
        self.base = f"{'https' if tls else 'http'}://{endpoint}"
        self.host = endpoint
        self.bucket, self.region, self.timeout = bucket, region, timeout
        self._ak, self._sk = access_key, secret_key
        self._ctx = ssl.create_default_context(cafile=ca_file or None) if tls else None
        self._made = False

    @classmethod
    def from_env(cls, default_bucket: str) -> S3Objects:
        """From S3_ENDPOINT, S3_BUCKET, S3_ACCESS_KEY, S3_SECRET_KEY (or _FILE), S3_REGION, S3_TLS, S3_CA_FILE."""
        secret = os.environ.get("S3_SECRET_KEY", "")
        if not secret and os.environ.get("S3_SECRET_KEY_FILE"):
            with open(os.environ["S3_SECRET_KEY_FILE"]) as f:
                secret = f.read().strip()
        endpoint, access = os.environ.get("S3_ENDPOINT", ""), os.environ.get("S3_ACCESS_KEY", "")
        if not endpoint or not access or not secret:
            raise ObjectError("S3_ENDPOINT, S3_ACCESS_KEY and S3_SECRET_KEY are required")
        if os.environ.get("KALDERA_ENV") == "production":
            if "-dev" in secret:
                raise ObjectError("development S3 credentials refused in production")
            if os.environ.get("S3_TLS") != "true":
                raise ObjectError("S3_TLS=true is required in production")
        return cls(
            endpoint,
            os.environ.get("S3_BUCKET") or default_bucket,
            access,
            secret,
            os.environ.get("S3_REGION") or "us-east-1",
            os.environ.get("S3_TLS") == "true",
            os.environ.get("S3_CA_FILE", ""),
        )

    def _request(self, method: str, path: str, body: bytes = b"", content_type: str = "") -> tuple[int, bytes]:
        now = dt.datetime.now(dt.timezone.utc)
        amz, day = now.strftime("%Y%m%dT%H%M%SZ"), now.strftime("%Y%m%d")
        payload = hashlib.sha256(body).hexdigest()
        quoted = urllib.parse.quote(path, safe="/-_.~")
        headers = {"host": self.host, "x-amz-content-sha256": payload, "x-amz-date": amz}
        if content_type:
            headers["content-type"] = content_type
        names = sorted(headers)
        canonical = "\n".join([method, quoted, "", *[f"{k}:{headers[k]}" for k in names], "", ";".join(names), payload])
        scope = f"{day}/{self.region}/s3/aws4_request"
        to_sign = f"AWS4-HMAC-SHA256\n{amz}\n{scope}\n{hashlib.sha256(canonical.encode()).hexdigest()}"
        k = _sign(_sign(_sign(_sign(f"AWS4{self._sk}".encode(), day), self.region), "s3"), "aws4_request")
        sig = hmac.new(k, to_sign.encode(), hashlib.sha256).hexdigest()
        h = {k: v for k, v in headers.items() if k != "host"}
        h["Authorization"] = (
            f"AWS4-HMAC-SHA256 Credential={self._ak}/{scope}, SignedHeaders={';'.join(names)}, Signature={sig}"
        )
        req = urllib.request.Request(
            self.base + quoted, data=body if method in ("PUT", "POST") else None, method=method, headers=h
        )
        try:
            with urllib.request.urlopen(req, timeout=self.timeout, context=self._ctx) as r:
                return int(r.status), r.read()
        except urllib.error.HTTPError as e:
            return int(e.code), e.read()
        except OSError as e:
            raise ObjectError(f"{method} {path}: {e}") from e

    def _bucket(self) -> None:
        if self._made:
            return
        status, _ = self._request("HEAD", f"/{self.bucket}")
        if status == 404:
            status, body = self._request("PUT", f"/{self.bucket}")
            if status not in (200, 409):
                raise ObjectError(f"creating bucket {self.bucket}: {status} {body[:200]!r}")
        elif status >= 300:
            raise ObjectError(f"bucket {self.bucket}: {status}")
        self._made = True

    def put(self, key: str, data: bytes, content_type: str = "application/octet-stream") -> None:
        """Store an object."""
        self._bucket()
        status, body = self._request("PUT", f"/{self.bucket}/{key}", data, content_type)
        if status >= 300:
            raise ObjectError(f"PUT {key}: {status} {body[:200]!r}")

    def get(self, key: str) -> bytes:
        """Read an object."""
        status, body = self._request("GET", f"/{self.bucket}/{key}")
        if status == 404:
            raise NotFound(key)
        if status >= 300:
            raise ObjectError(f"GET {key}: {status}")
        return body

    def delete(self, key: str) -> None:
        """Remove an object."""
        status, _ = self._request("DELETE", f"/{self.bucket}/{key}")
        if status >= 300 and status != 404:
            raise ObjectError(f"DELETE {key}: {status}")

    def ready(self) -> bool:
        """Whether the bucket answers (created on first use)."""
        try:
            self._bucket()
            return True
        except ObjectError:
            return False
