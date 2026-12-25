"""The platform token of a notebook server started by the platform's JupyterHub.

The token is not in the server's environment: the hub keeps it, renews it while the person has Notebooks open in the
console, and gives it to the server that asks with its own hub API token.
"""

from __future__ import annotations

import json
import time
import urllib.error
import urllib.request
from datetime import datetime

#: Fetch a new token when the cached one has less than this many seconds left.
_MARGIN_S = 120

EXPIRED = (
    "The notebook's platform access has expired. Open Notebooks in the console to renew it, then run the cell again."
)


class HubToken:
    """Fetches the person's platform token from the hub and caches it until shortly before it expires."""

    def __init__(self, api_url: str, api_token: str, timeout: float = 10.0) -> None:
        self.url = api_url.rstrip("/") + "/kaldera/token"
        self.api_token = api_token
        self.timeout = timeout
        self._token = ""
        self._expires = 0.0

    def get(self) -> str:
        """The current token, fetched from the hub when the cached one is about to expire."""
        from .client import PlatformError

        if self._token and self._expires - time.time() > _MARGIN_S:
            return self._token
        req = urllib.request.Request(self.url, headers={"Authorization": f"token {self.api_token}"})
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as resp:
                body = json.loads(resp.read())
        except urllib.error.HTTPError as e:
            if e.code in (401, 403, 404, 410):
                raise PlatformError(401, EXPIRED) from None
            raise PlatformError(e.code, e.read().decode("utf-8", "replace")) from None
        except urllib.error.URLError as e:
            raise PlatformError(0, f"the notebook hub could not be reached: {e.reason}") from None
        token = body.get("token") or ""
        expires = datetime.fromisoformat(str(body.get("expires_at", "")).replace("Z", "+00:00")).timestamp()
        if not token or expires <= time.time():
            raise PlatformError(401, EXPIRED)
        self._token, self._expires = token, expires
        return token
