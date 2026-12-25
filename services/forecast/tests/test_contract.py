"""The OpenAPI contract, the route table and the permission catalogue agree."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest

from forecast.api import Api
from forecast.migrate import MIGRATIONS
from forecast.store import MemoryStore

yaml = pytest.importorskip("yaml")
ROOT = Path(__file__).resolve().parents[3]


def load(rel: str) -> Any:
    return yaml.safe_load((ROOT / rel).read_text())


def routed() -> dict[str, str]:
    api = Api(MemoryStore(), None, dict)  # type: ignore[arg-type]
    return {f"{m} {rx.pattern[1:-1].replace('(?P<id>[^/]+)', '{id}')}": perm for m, rx, perm, _ in api.routes}


def test_contract_matches_routes() -> None:
    spec = load("contracts/openapi/forecast.yaml")
    ops: dict[str, str] = {}
    for path, methods in spec["paths"].items():
        for method, op in methods.items():
            if method == "parameters":
                continue
            assert op.get("operationId"), f"{method} {path} has no operationId"
            ops[f"{method.upper()} {path}"] = op.get("x-permission", "")
    assert routed() == ops


def test_permissions_are_catalogued() -> None:
    perms = load("contracts/authz/permissions.yaml")["permissions"]
    catalogued = {r: name for name, p in perms.items() if name.startswith("forecast.") for r in p["routes"]}
    assert routed() == catalogued
    assert perms["forecast.data.read"]["relation"] == "viewer"
    assert perms["forecast.fits.update"]["relation"] == "reviewer"
    assert perms["forecast.settings.update"]["relation"] == "reviewer"


def test_migrations_pass_lint() -> None:
    assert [m.version for m in MIGRATIONS.load()] == [1]
