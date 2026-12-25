from __future__ import annotations

import json
import threading
from collections.abc import Iterator
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, HTTPServer
from typing import Any

import pytest

from kaldera import Client, PlatformError


class _Hub:
    def __init__(self) -> None:
        self.calls = 0
        self.status = 200
        self.expires = datetime.now(timezone.utc) + timedelta(minutes=30)


@pytest.fixture
def hub() -> Iterator[tuple[_Hub, str]]:
    state = _Hub()

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self) -> None:
            state.calls += 1
            if self.path != "/hub/api/kaldera/token" or self.headers.get("Authorization") != "token server-secret":
                self.send_response(403)
                self.end_headers()
                return
            self.send_response(state.status)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            body: dict[str, Any] = {"token": f"platform-{state.calls}", "expires_at": state.expires.isoformat()}
            self.wfile.write(json.dumps(body).encode())

        def log_message(self, *args: object) -> None:
            pass

    srv = HTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    yield state, f"http://127.0.0.1:{srv.server_address[1]}/hub/api"
    srv.shutdown()


def test_a_notebook_client_takes_its_token_from_the_hub_and_caches_it(
    hub: tuple[_Hub, str], monkeypatch: pytest.MonkeyPatch
) -> None:
    state, url = hub
    monkeypatch.delenv("KALDERA_TOKEN", raising=False)
    monkeypatch.setenv("JUPYTERHUB_API_URL", url)
    monkeypatch.setenv("JUPYTERHUB_API_TOKEN", "server-secret")
    c = Client()
    assert c.token == "platform-1"
    assert c.token == "platform-1"
    assert state.calls == 1

    state.expires = datetime.now(timezone.utc) + timedelta(seconds=30)
    c2 = Client()
    assert c2.token == "platform-2"
    assert c2.token == "platform-3", "a token about to expire is fetched again"


def test_an_expired_hub_token_says_how_to_renew_it(hub: tuple[_Hub, str], monkeypatch: pytest.MonkeyPatch) -> None:
    state, url = hub
    monkeypatch.delenv("KALDERA_TOKEN", raising=False)
    monkeypatch.setenv("JUPYTERHUB_API_URL", url)
    monkeypatch.setenv("JUPYTERHUB_API_TOKEN", "server-secret")
    state.status = 410
    with pytest.raises(PlatformError, match="Open Notebooks in the console"):
        _ = Client().token


def test_an_explicit_or_environment_token_wins_over_the_hub(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("JUPYTERHUB_API_URL", "http://127.0.0.1:9/hub/api")
    monkeypatch.setenv("JUPYTERHUB_API_TOKEN", "server-secret")
    monkeypatch.setenv("KALDERA_TOKEN", "from-env")
    assert Client().token == "from-env"
    assert Client(token="explicit").token == "explicit"
    c = Client()
    c.token = "set-later"
    assert c.token == "set-later"
