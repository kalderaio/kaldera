"""The OpenAPI spec, the served routes and the permission table agree."""

from __future__ import annotations

from pathlib import Path

import yaml
from conftest import Served

from asl.api import Api

ROOT = Path(__file__).resolve().parents[3]


def test_spec_routes_and_permissions_agree(served: Served) -> None:
    spec = yaml.safe_load((ROOT / "contracts/openapi/asl.yaml").read_text())
    perms = yaml.safe_load((ROOT / "contracts/authz/permissions.yaml").read_text())["permissions"]
    documented = {(m.upper(), path, op["x-permission"]) for path, ops in spec["paths"].items() for m, op in ops.items()}
    routes = {
        (m, rx.pattern[1:-1].replace("(?P<id>[^/]+)", "{id}"), p)
        for m, rx, p, _ in Api(served.store, served.pipeline, served.tunings).routes
    }
    assert documented == routes
    for method, path, perm in routes:
        assert f"{method} {path}" in perms[perm]["routes"], (perm, method, path)
    assert {k for k in perms if k.startswith("asl.")} == {p for _, _, p in routes}
