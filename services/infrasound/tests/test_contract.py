"""The OpenAPI contract, the route table and the permission catalogue agree; the demo's seed validates."""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

import pytest

from infrasound.api import Api
from infrasound.cameras import parse as parse_camera
from infrasound.pipeline import ArrayProcessor
from infrasound.settings import KIND, MemorySettings, check_unique, validate
from infrasound.store import MemoryStore

yaml = pytest.importorskip("yaml")
ROOT = Path(__file__).resolve().parents[3]


def load(rel: str) -> Any:
    return yaml.safe_load((ROOT / rel).read_text())


def routed() -> dict[str, str]:
    api = Api(MemoryStore(), MemorySettings(), ArrayProcessor(MemoryStore(), None, lambda v: None))  # type: ignore[arg-type]
    group = re.compile(r"\(\?P<(\w+)>\[\^/\]\+\)")
    return {m + " " + group.sub(r"{\1}", rx.pattern[1:-1]): perm for m, rx, perm, _ in api.routes}


def test_contract_matches_routes() -> None:
    spec = load("contracts/openapi/infrasound.yaml")
    ops: dict[str, str] = {}
    for path, methods in spec["paths"].items():
        for method, op in methods.items():
            assert op.get("operationId"), f"{method} {path} has no operationId"
            ops[f"{method.upper()} {path}"] = op.get("x-permission", "")
    assert routed() == ops


def test_permissions_are_catalogued() -> None:
    perms = load("contracts/authz/permissions.yaml")["permissions"]
    catalogued = {r: name for name, p in perms.items() if name.startswith("infrasound.") for r in p["routes"]}
    assert routed() == catalogued
    assert perms["infrasound.arrays.read"]["relation"] == "viewer"
    assert perms["infrasound.settings.update"]["relation"] == "reviewer"
    assert perms["infrasound.cameras.update"]["relation"] == "reviewer"


def test_demo_seed_validates() -> None:
    seed = json.loads((ROOT / "deploy/local/config/infrasound.json").read_text())
    assert seed["kind"] == KIND
    docs = {k: validate(k, v) for k, v in seed["scopes"].items()}
    for k, v in docs.items():
        check_unique(k, v, docs)
    for c in seed["cameras"]:
        cam = parse_camera(c["sid"], {k: v for k, v in c.items() if k != "sid"})
        assert cam.baseline is not None and cam.rois
