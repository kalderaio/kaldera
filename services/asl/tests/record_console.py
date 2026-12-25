"""Records the API's answers over the synthetic world for the console's tests:
cd services/asl && python tests/record_console.py ../../console/apps/rsam/src/asl/test/recorded.json"""

from __future__ import annotations

import json
import sys
import urllib.request
from dataclasses import replace
from datetime import timedelta
from pathlib import Path

from conftest import SITES, T0, TUNE, FakeIam, FakeSource, token
from kaldera.service.authz import Authorizer
from kaldera.service.http import Readiness, serve
from test_calibrate import world

from asl.api import Api
from asl.calibrate import CodaParams, process_queue
from asl.pipeline import Pipeline
from asl.settings import Grid, Tuning
from asl.store import Calibration, MemoryStore

HOURS = 2


def main(out: Path) -> None:
    tune = replace(TUNE, volcano="volcano1", grid=Grid(half_width_km=5.0, spacing_m=200.0))
    store = MemoryStore()
    source = world()
    source.tune = replace(source.tune, site_factors={**SITES, "XX.S01": 1.25, "XX.S05": 0.85})
    source.events.pop("unlocated")
    Pipeline(store, FakeSource(tune, sites=source.tune.site_factors)).compute(
        tune, T0.timestamp(), T0.timestamp() + HOURS * 3600
    )
    now = T0 + timedelta(hours=HOURS)
    events = sorted(source.events)
    for i, (cid, review) in enumerate([("cal-2", "pending"), ("cal-1", "accepted")]):
        store.put_calibration(
            Calibration(cid, "volcano1", events[i:], vars(CodaParams()), "queued", review, "reviewer@example.org", now)
        )
    tunings: dict[str, Tuning] = {"volcano1": tune}
    process_queue(store, source, lambda: tunings)
    for cid in ("cal-1", "cal-2"):
        c = store.calibration(cid)
        assert c and c.status == "done"
        reviewed = {"reviewed_by": "reviewer@example.org", "reviewed_at": now} if c.review == "accepted" else {}
        store.put_calibration(replace(c, finished_at=now, **reviewed))  # type: ignore[arg-type]
    api = Api(store, Pipeline(store, source), lambda: tunings, lambda: {"volcano1": "Volcano 1"}, now=lambda: now)
    iam = FakeIam()
    srv = serve("127.0.0.1:0", api, Authorizer("http://iam.invalid", ttl_s=0.0, fetch=iam), Readiness({}, ttl_s=0))
    base = f"http://127.0.0.1:{srv.server_address[1]}"

    def get(path: str) -> object:
        req = urllib.request.Request(base + path, headers={"Authorization": f"Bearer {token('viewer@example.org')}"})
        with urllib.request.urlopen(req, timeout=60) as r:
            return json.loads(r.read())

    start = (now - timedelta(hours=HOURS)).isoformat().replace("+00:00", "Z")
    end = now.isoformat().replace("+00:00", "Z")
    rec: dict[str, object] = {"recorded_at": end}
    for path in ["/volcanoes", "/volcanoes/volcano1/grid", "/summary", "/calibrations", "/alarms"]:
        rec[path] = get(f"/v1{path}")
    rec["/locations"] = get(f"/v1/locations?start={start}&end={end}&edge=true")
    rec["/dr"] = get(f"/v1/dr?start={start}&end={end}")
    rec["/surface"] = get(f"/v1/surface?time={end}")
    for cid in ("cal-1", "cal-2"):
        rec[f"/calibrations/{cid}"] = get(f"/v1/calibrations/{cid}")
    srv.shutdown()
    out.write_text(json.dumps(rec, separators=(",", ":")) + "\n")


if __name__ == "__main__":
    main(Path(sys.argv[1]))
