"""Command line: compute one window, or run live."""

from __future__ import annotations

import argparse
import json
import logging
import os

from kaldera import Client
from kaldera.lease import from_env
from kaldera.settings import VolcanoSettings
from obspy import UTCDateTime

from . import __doc__ as package_doc
from .compute import compute
from .live import live
from .measures import config_from_settings


def main() -> None:
    """Run once over a window, or live."""
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
    p = argparse.ArgumentParser(description=(package_doc or "spectral").split("\n")[0])
    p.add_argument("--once", action="store_true")
    p.add_argument("--start")
    p.add_argument("--end")
    p.add_argument("--channel", default="HHZ", help="input channel for --once")
    a = p.parse_args()
    client = Client()
    if a.once:
        if not (a.start and a.end):
            p.error("--once needs --start and --end")
        n = compute(client, UTCDateTime(a.start), UTCDateTime(a.end), a.channel, config_from_settings({}))
        print(json.dumps({"published": n}))
        return
    settings = VolcanoSettings(client).start()
    live(client, settings.all, os.environ.get("SPECTRAL_STATE", ".state/spectral.json"), from_env().start())
