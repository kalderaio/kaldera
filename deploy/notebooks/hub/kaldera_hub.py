"""JupyterHub sign-in through the kaldera console, and the person's platform token for their notebook server.

The console frames the hub. The sign-in page asks the console (its parent window) for a token by postMessage; the
token is an IAM token exchanged for the audience "notebooks". The hub checks it with IAM, signs the person in under
their email, and keeps the token in the encrypted auth state. The console hands a new token over the same way before
the old one expires. A notebook server reads the current token from GET /hub/api/kaldera/token with its own hub API
token, so the token never sits in the server's environment.
"""

from __future__ import annotations

import json
from datetime import datetime, timezone
from typing import Any

from jupyterhub.apihandlers import APIHandler
from jupyterhub.auth import Authenticator
from jupyterhub.handlers import BaseHandler
from jupyterhub.utils import url_path_join
from tornado import web
from tornado.httpclient import AsyncHTTPClient, HTTPClientError, HTTPRequest
from traitlets import Unicode

AUDIENCE = "notebooks"


class TokenRefused(Exception):
    """IAM did not accept the token for notebooks."""


def script_json(value: Any) -> str:
    """value as a JavaScript literal that is safe inside a script element."""
    return json.dumps(value).replace("<", "\\u003c").replace(">", "\\u003e").replace("&", "\\u0026")


def parse_time(value: str) -> datetime:
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


def identity(me: dict[str, Any], audience: str = AUDIENCE) -> dict[str, Any]:
    """The hub user an IAM /v1/me answer stands for, or TokenRefused."""
    if me.get("kind") != "exchange" or me.get("audience") != audience:
        raise TokenRefused(f"not a token exchanged for {audience}")
    subject = str(me.get("subject") or "").strip().lower()
    if "@" not in subject:
        raise TokenRefused("the token names no person")
    expires = me.get("expires_at")
    if not expires or parse_time(expires) <= datetime.now(timezone.utc):
        raise TokenRefused("the token has expired")
    return {"name": subject, "groups": list(me.get("groups") or []), "expires_at": expires}


class ConsoleAuthenticator(Authenticator):
    iam_url = Unicode("http://localhost:8091", config=True, help="IAM base URL, as the hub reaches it")
    console_origin = Unicode("http://localhost:5173", config=True, help="The console origin that frames the hub")
    audience = Unicode(AUDIENCE, config=True)

    def login_url(self, base_url: str) -> str:
        return url_path_join(base_url, "kaldera/login")

    def get_handlers(self, app: Any) -> list[tuple[str, type]]:
        return [("/kaldera/login", ConsoleLoginHandler), ("/api/kaldera/token", PlatformTokenHandler)]

    async def check_token(self, token: str) -> dict[str, Any]:
        req = HTTPRequest(
            url_path_join(self.iam_url, "v1/me"), headers={"Authorization": f"Bearer {token}"}, request_timeout=10
        )
        try:
            resp = await AsyncHTTPClient().fetch(req)
        except HTTPClientError as e:
            raise TokenRefused(f"IAM refused the token ({e.code})") from None
        return identity(json.loads(resp.body), self.audience)

    async def authenticate(self, handler: Any, data: dict[str, Any]) -> dict[str, Any] | None:
        token = str((data or {}).get("token") or "")
        if not token:
            return None
        try:
            who = await self.check_token(token)
        except TokenRefused as e:
            self.log.warning("kaldera sign-in refused: %s", e)
            return None
        return {
            "name": who["name"],
            "auth_state": {"token": token, "expires_at": who["expires_at"], "groups": who["groups"]},
        }

    async def refresh_user(self, user: Any, handler: Any = None) -> bool | dict[str, Any]:
        state = await user.get_auth_state()
        if not state or parse_time(state["expires_at"]) <= datetime.now(timezone.utc):
            return False
        return True


PAGE = """<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Notebooks</title>
<style>body{{font:14px system-ui,sans-serif;color:#555;display:grid;place-items:center;height:100vh;margin:0}}</style>
</head><body><p id="msg">Connecting to the console…</p>
<script>
const consoleOrigin = {origin};
const renew = {renew};
const next = {next};
const msg = document.getElementById("msg");
if (window.parent === window) {{
  msg.textContent = "Open Notebooks from the console to sign in.";
}} else {{
  window.addEventListener("message", async (e) => {{
    if (e.origin !== consoleOrigin || e.source !== window.parent) return;
    if (!e.data || e.data.type !== "kaldera-notebooks:token" || typeof e.data.token !== "string") return;
    const res = await fetch(location.pathname, {{
      method: "POST", credentials: "same-origin",
      headers: {{ "Content-Type": "application/json" }},
      body: JSON.stringify({{ token: e.data.token }}),
    }});
    if (!res.ok) {{
      window.parent.postMessage({{ type: "kaldera-notebooks:refused", status: res.status }}, consoleOrigin);
      msg.textContent = "The console's sign-in was refused.";
      return;
    }}
    window.parent.postMessage({{ type: renew ? "kaldera-notebooks:renewed" : "kaldera-notebooks:signed-in" }}, consoleOrigin);
    if (!renew) location.replace(next);
  }});
  window.parent.postMessage({{ type: "kaldera-notebooks:ready", renew }}, consoleOrigin);
}}
</script></body></html>"""


class ConsoleLoginHandler(BaseHandler):
    """GET serves the page that asks the console for a token; POST (JSON only) signs in or renews with it."""

    def check_xsrf_cookie(self) -> None:
        # A JSON body cannot be sent cross-site without a CORS preflight, which the hub never grants; the token is
        # the credential.
        return None

    def _next(self) -> str:
        nxt = self.get_argument("next", "")
        if nxt.startswith("/") and not nxt.startswith("//"):
            return nxt
        return url_path_join(self.hub.base_url, "spawn")

    async def get(self) -> None:
        auth = self.authenticator
        self.set_header("Cache-Control", "no-store")
        self.finish(
            PAGE.format(
                origin=script_json(auth.console_origin),
                renew="true" if self.get_argument("renew", "") == "1" else "false",
                next=script_json(self._next()),
            )
        )

    async def post(self) -> None:
        if not self.request.headers.get("Content-Type", "").startswith("application/json"):
            raise web.HTTPError(415, "JSON only")
        try:
            token = str(json.loads(self.request.body or b"{}").get("token") or "")
        except ValueError:
            raise web.HTTPError(400, "invalid JSON") from None
        user = await self.login_user({"token": token})
        if user is None:
            raise web.HTTPError(403, "sign-in refused")
        self.set_header("Content-Type", "application/json")
        self.finish(json.dumps({"name": user.name}))


class PlatformTokenHandler(APIHandler):
    """The current platform token of the user who owns the calling hub API token (their notebook server)."""

    async def get(self) -> None:
        user = self.current_user
        if user is None or getattr(user, "kind", "user") != "user":
            raise web.HTTPError(403)
        state = await user.get_auth_state()
        if not state:
            raise web.HTTPError(404, "no token")
        if parse_time(state["expires_at"]) <= datetime.now(timezone.utc):
            raise web.HTTPError(410, "expired")
        self.set_header("Cache-Control", "no-store")
        self.write({"token": state["token"], "expires_at": state["expires_at"]})
