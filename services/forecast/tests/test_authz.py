"""A delegated token speaks for the person; the acting service is kept for the audit trail."""

from __future__ import annotations

import base64
import json

from kaldera.service.authz import Authorizer


def _token(claims: dict[str, object]) -> str:
    body = base64.urlsafe_b64encode(json.dumps(claims).encode()).decode().rstrip("=")
    return f"{body}.v1.k.sig"


def _allow(url: str, token: str) -> tuple[int, bytes]:
    perm = url.split("permission=")[1]
    res = {"results": [{"resource": "//iam.openkaldera.org/platform", "permission": perm, "allowed": True}]}
    return 200, json.dumps(res).encode()


def test_delegated_caller_is_the_person_via_the_service() -> None:
    a = Authorizer("http://iam.invalid", ttl_s=0.0, fetch=_allow)
    tok = _token({"sub": "ana@x.test", "kind": "delegated", "aud": "assistant", "act": "service:assistant"})
    c = a.require("Bearer " + tok, "forecast.data.read")
    assert (c.actor, c.via) == ("ana@x.test", "service:assistant")
    exchanged = _token({"sub": "ana@x.test", "kind": "exchange", "act": "service:x"})
    c = a.require("Bearer " + exchanged, "forecast.data.read")
    assert (c.actor, c.via) == ("ana@x.test", "")
