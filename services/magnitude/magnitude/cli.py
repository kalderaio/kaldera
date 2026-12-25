"""Command line: follow the catalogue, or measure one event and print the result."""

from __future__ import annotations

import argparse
import json
import logging
import os
from datetime import datetime

from kaldera import Client
from kaldera.lease import from_env
from kaldera.runtime import serve_health

from . import __doc__ as package_doc
from .follower import App
from .measure import measure


def main() -> None:
    """Measure one event, or follow the catalogue."""
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
    p = argparse.ArgumentParser(description=(package_doc or "magnitude").split("\n")[0])
    p.add_argument("--event", help="measure this event, print the measurements, and exit")
    p.add_argument("--replay", nargs=2, metavar=("START", "END"), help="measure every event in the range and exit")
    a = p.parse_args()
    app = App(Client())
    if a.event:
        app.refresh()
        ev = app.client.get_event(a.event)
        print(json.dumps(measure(app.client, ev, app.volcanoes[ev["volcano"]], app.inventories), indent=2))
        return
    if a.replay:
        start, end = (datetime.fromisoformat(t.replace("Z", "+00:00")) for t in a.replay)
        print(f"{app.replay(start, end)} events measured")
        return
    serve_health(os.environ.get("MAGNITUDE_HTTP", ":8110"), lambda: app.connected)
    app.run(float(os.environ.get("MAGNITUDE_BACKFILL", "24")), from_env().start())
