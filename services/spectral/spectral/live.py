"""Live mode: for every volcano whose settings turn spectral on, each minute LAG seconds after it ends, on the
volcano's stations with its bands, resuming from the saved state; /readyz reports progress. Settings are re-read every
30 to 60 s.

With several replicas only the leader (kaldera.lease) computes and publishes; a follower waits, ready. On taking
over it starts from its own saved state, or the last hour: the records it republishes are identical, and the archive
stores them once."""

from __future__ import annotations

import logging
import os
import time
from collections.abc import Callable
from typing import Any

from kaldera import Client
from kaldera.lease import Leader
from kaldera.runtime import run_minutes, serve_health
from kaldera.settings import enabled_volcanoes
from obspy import UTCDateTime

from .compute import compute
from .measures import Config, config_from_settings

LOG = logging.getLogger("spectral")
LAST_OK = [0.0]

Job = tuple[frozenset[str], str, int, Config]


def jobs(volcanoes: dict[str, dict[str, Any]]) -> dict[str, Job]:
    """(stations, input channel, lag, bands) of each volcano with spectral on; one with bad bands is left out."""
    out: dict[str, Job] = {}
    for vid, v in enabled_volcanoes(volcanoes, "spectral").items():
        s = v["spectral"]
        try:
            cfg = config_from_settings(s)
        except ValueError as e:
            LOG.warning("%s: spectral settings refused: %s", vid, e)
            continue
        out[vid] = (frozenset(v.get("stations") or []), s.get("input_channel", "HHZ"), int(s.get("lag_s", 120)), cfg)
    return out


def live(
    client: Client,
    volcanoes: Callable[[], dict[str, dict[str, Any]]],
    state_path: str,
    leader: Leader | None = None,
    sleep: Callable[[float], None] = time.sleep,
) -> None:
    """Compute each volcano's minutes forever, resuming from the saved state."""

    def ready() -> bool:
        lag = max([120, *(j[2] for j in jobs(volcanoes()).values())])
        return time.time() - LAST_OK[0] <= 180 + lag

    serve_health(os.environ.get("SPECTRAL_HTTP", ":8104"), ready)

    def one(vid: str, start: float, end: float) -> None:
        job = jobs(volcanoes()).get(vid)
        if job is not None:
            compute(client, UTCDateTime(start), UTCDateTime(end), job[1], job[3], job[0])

    def progress() -> None:
        LAST_OK[0] = time.time()

    run_minutes(lambda: {k: j[2] for k, j in jobs(volcanoes()).items()}, one, state_path, leader, progress, sleep)
