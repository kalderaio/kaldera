"""What a service runs: the platform release from KALDERA_RELEASE (set on the pod by the release), and the commit and
build-inputs hash its image was built from (KALDERA_COMMIT and KALDERA_INPUTS, set by the image build)."""

from __future__ import annotations

import os

__all__ = ["COMMIT_HEADER", "HEADER", "headers", "info"]

HEADER = "Kaldera-Release"
COMMIT_HEADER = "Kaldera-Commit"


def info() -> dict[str, str]:
    """{release, commit, inputs}, as GET /version answers it; the release is 0.0.0-dev outside a deployment."""
    return {
        "release": os.environ.get("KALDERA_RELEASE") or "0.0.0-dev",
        "commit": os.environ.get("KALDERA_COMMIT", ""),
        "inputs": os.environ.get("KALDERA_INPUTS", ""),
    }


def headers() -> dict[str, str]:
    """The response headers /readyz and /version carry."""
    v = info()
    return {HEADER: v["release"], COMMIT_HEADER: v["commit"]}
