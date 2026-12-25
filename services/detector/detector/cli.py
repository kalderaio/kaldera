"""Command line: follow SeedLink and post events, or replay an archived window and print them."""

from __future__ import annotations

import argparse
import json
import logging
import os
import time

from kaldera import Client
from kaldera.lease import from_env
from kaldera.runtime import follow_seedlink, replay_records, serve_health
from kaldera.settings import VolcanoSettings
from obspy import Trace

from . import __doc__ as package_doc
from .events import post_all, to_event
from .swarm import Notifier
from .volcanoes import VolcanoDetectors


def main() -> None:
    """Follow SeedLink, or replay a window."""
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
    p = argparse.ArgumentParser(description=(package_doc or "detector").split("\n")[0])
    p.add_argument("--replay", nargs=2, metavar=("START", "END"))
    a = p.parse_args()
    client = Client()
    dets = VolcanoDetectors()
    settings = VolcanoSettings(client)
    settings.on_change = lambda _change: dets.apply(settings.all())
    if a.replay:
        settings.refresh()
        channels = ",".join(sorted({c for p in dets.plans.values() for c in p.channels}))
        for tr in replay_records(client, a.replay[0], a.replay[1], channels) if channels else ():
            for vid, ev in dets.feed(tr):
                print(json.dumps(to_event(vid, ev)))
        return
    leader = from_env().start()
    settings.start()
    serve_health(os.environ.get("DETECTOR_HTTP", ":8109"), lambda: not dets.plans or time.time() - dets.last_data < 60)

    if os.environ.get("KALDERA_ALARMS_URL"):
        Notifier(client, lambda: dets.notices(settings.all()), leader.is_leader).start()

    def on_trace(tr: Trace) -> None:
        for vid, ev in dets.feed(tr):
            post_all(client, vid, [ev], leader)
        for vid, lone in dets.take_lone():
            post_all(client, vid, [], leader, lone)

    follow_seedlink(os.environ.get("DETECTOR_SEEDLINK", "localhost:18000"), dets.select, on_trace)
