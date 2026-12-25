"""The OpenAPI contract, the route table and the permission catalogue agree."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest

from similarity.api import Api
from similarity.multiplets import Multiplets
from similarity.store import MemoryStore

yaml = pytest.importorskip("yaml")
ROOT = Path(__file__).resolve().parents[3]


def load(rel: str) -> Any:
    return yaml.safe_load((ROOT / rel).read_text())


def test_contract_matches_routes() -> None:
    spec = load("contracts/openapi/similarity.yaml")
    ops: dict[str, str] = {}
    for path, methods in spec["paths"].items():
        for method, op in methods.items():
            if method == "parameters":
                continue
            assert op.get("operationId"), f"{method} {path} has no operationId"
            ops[f"{method.upper()} {path}"] = op.get("x-permission", "")
    api = Api(MemoryStore(), Multiplets(MemoryStore(), None), dict)  # type: ignore[arg-type]
    routed = {f"{m} {rx.pattern[1:-1].replace('(?P<id>[^/]+)', '{id}')}": perm for m, rx, perm, _ in api.routes}
    assert routed == ops


def test_permissions_are_catalogued() -> None:
    perms = load("contracts/authz/permissions.yaml")["permissions"]
    catalogued = {r: name for name, p in perms.items() if name.startswith("similarity.") for r in p["routes"]}
    api = Api(MemoryStore(), Multiplets(MemoryStore(), None), dict)  # type: ignore[arg-type]
    routed = {f"{m} {rx.pattern[1:-1].replace('(?P<id>[^/]+)', '{id}')}": perm for m, rx, perm, _ in api.routes}
    assert routed == catalogued
    assert perms["similarity.families.read"]["relation"] == "viewer"
    assert perms["similarity.templates.update"]["relation"] == "reviewer"
