"""The OpenAPI contract, the route table, the permission catalogue and the service grants agree."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest

from momenttensor.api import Api
from momenttensor.store import MemoryStore

yaml = pytest.importorskip("yaml")
ROOT = Path(__file__).resolve().parents[3]


def load(rel: str) -> Any:
    return yaml.safe_load((ROOT / rel).read_text())


def routed() -> dict[str, str]:
    api = Api(MemoryStore(), dict, dict)  # type: ignore[arg-type]
    return {f"{m} {rx.pattern[1:-1].replace('(?P<id>[^/]+)', '{id}')}": perm for m, rx, perm, _ in api.routes}


def test_contract_matches_routes() -> None:
    spec = load("contracts/openapi/momenttensor.yaml")
    ops = {
        f"{method.upper()} {path}": op.get("x-permission", "")
        for path, methods in spec["paths"].items()
        for method, op in methods.items()
        if method != "parameters"
    }
    assert routed() == ops


def test_permissions_are_catalogued_on_the_catalogue() -> None:
    perms = load("contracts/authz/permissions.yaml")["permissions"]
    catalogued = {r: name for name, p in perms.items() if name.startswith("momenttensor.") for r in p["routes"]}
    assert routed() == catalogued
    assert perms["momenttensor.runs.read"] == {
        "type": "catalogue",
        "relation": "viewer",
        "routes": ["GET /v1/runs", "GET /v1/runs/{id}"],
    }
    assert perms["momenttensor.runs.create"]["relation"] == "analyst"


def test_the_manifest_and_grants() -> None:
    manifest = load("services/momenttensor/service.yaml")
    assert manifest["outputs"]["http"]["port"] == 8127
    grants = (ROOT / "platform/internal/authz/service_grants.go").read_text()
    for rel in ("viewer", "measurer"):
        assert f'{{User: "service:momenttensor", Relation: "{rel}", Object: Platform}}' in grants
