"""Command line: follow the catalogue, classify one event or a range, train a model, or evaluate suggestions."""

from __future__ import annotations

import argparse
import json
import logging
import os
from datetime import datetime, timezone
from typing import Any

from kaldera import Client
from kaldera.lease import from_env
from kaldera.service.authz import Authorizer

from . import __doc__ as package_doc
from . import model as models
from .classify import suggest
from .features import measure
from .follower import App
from .server import reader_for, serve
from .settings import settings


def when(s: str) -> datetime:
    """An RFC 3339 time (UTC when no zone is given)."""
    t = datetime.fromisoformat(s.replace("Z", "+00:00"))
    return t if t.tzinfo else t.replace(tzinfo=timezone.utc)


def reviewed(client: Client, volcano: str, start: datetime, end: datetime) -> list[dict[str, Any]]:
    """The window's events an analyst reviewed."""
    evs = client.list_events(volcano, start, end, status=list(models.REVIEWED))
    return [e for e in evs if not e.get("deleted_at")]


def train(client: Client, a: argparse.Namespace) -> None:
    """Train a model on the reviewed events, print its report, and write both."""
    v = next((v for v in client.volcanoes() if v["id"] == a.volcano), None)
    if v is None:
        raise SystemExit(f"no volcano {a.volcano}")
    s = settings(v)
    cache_path = a.cache or os.path.splitext(a.out)[0] + ".features.json"
    cache: dict[str, Any] = {}
    if os.path.exists(cache_path):
        with open(cache_path) as f:
            cache = json.load(f)
    examples = []
    for ev in reviewed(client, a.volcano, when(a.start), when(a.end)):
        hit = cache.get(ev["id"])
        if hit is None or hit["version"] != ev["version"]:
            hit = {"version": ev["version"], "type": ev["type"], "features": measure(client, ev, s)}
            cache[ev["id"]] = hit
        hit["type"] = ev["type"]
        if hit["features"]:
            examples.append((hit["features"], ev["type"]))
    with open(cache_path, "w") as f:
        json.dump(cache, f)
    try:
        m, report = models.train(examples, a.min_examples or s.min_examples)
    except ValueError as e:
        raise SystemExit(f"not trained: {e}") from None
    rpath = models.save(m, report, a.out)
    print(json.dumps(report, indent=2))
    print(f"model {a.out}, report {rpath}; set the volcano's classification mode to model and model to its path")


def evaluate(client: Client, a: argparse.Namespace) -> None:
    """Print how often the suggestions agree with analysts' final types."""
    pairs = [
        (ev["classification"]["suggested_type"], ev["type"])
        for ev in reviewed(client, a.volcano, when(a.start), when(a.end))
        if ev.get("classification")
    ]
    print(json.dumps(models.agreement(pairs), indent=2))


def main() -> None:
    """Classify one event, a range, train, evaluate, or follow the catalogue."""
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
    p = argparse.ArgumentParser(description=(package_doc or "classifier").split("\n")[0])
    p.add_argument("--event", help="classify this event, print the measures and suggestion, write nothing, and exit")
    p.add_argument("--replay", nargs=2, metavar=("START", "END"), help="classify every event in the range and exit")
    sub = p.add_subparsers(dest="command")
    for name, fn in (("train", train), ("evaluate", evaluate)):
        c = sub.add_parser(name, help=(fn.__doc__ or "").split("\n")[0])
        c.set_defaults(fn=fn)
        c.add_argument("--volcano", required=True)
        c.add_argument("--start", required=True)
        c.add_argument("--end", required=True)
        if name == "train":
            c.add_argument("--out", default="", help="model file, default <volcano>.joblib")
            c.add_argument("--cache", default="", help="measures cache, default beside the model")
            c.add_argument("--min-examples", type=int, default=0, help="default: the volcano's min_examples")
    a = p.parse_args()
    client = Client()
    if a.command:
        if a.command == "train" and not a.out:
            a.out = f"{a.volcano}.joblib"
        a.fn(client, a)
        return
    app = App(client)
    if a.event:
        app.refresh()
        ev = client.get_event(a.event)
        s = app.settings[ev["volcano"]]
        f = measure(client, ev, s)
        print(json.dumps({"features": f, "suggestion": suggest(f, s, app.models) if f else None}, indent=2))
        return
    if a.replay:
        print(f"{app.replay(when(a.replay[0]), when(a.replay[1]))} events classified")
        return
    authz = Authorizer(os.environ.get("CLASSIFIER_IAM_URL", "http://localhost:8091"))
    serve(os.environ.get("CLASSIFIER_HTTP", ":8106"), app, authz, reader_for(client), lambda: app.connected)
    app.run(float(os.environ.get("CLASSIFIER_BACKFILL", "24")), from_env().start())
