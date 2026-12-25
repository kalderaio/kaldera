"""Generate GCF conformance vectors with ObsPy, an implementation independent of ours.

Writes shared/gcf/testdata/<name>.gcf and <name>.json (expected samples per block run, as decoded by ObsPy).
Run once when vectors change:  python -I scripts/test/conformance/gen_gcf_vectors.py <repo root>
Needs: obspy.
"""
import json
import os
import sys

import numpy as np
from obspy import Stream, Trace, UTCDateTime, read

root = sys.argv[1]
out = os.path.join(root, "shared", "gcf", "testdata")
os.makedirs(out, exist_ok=True)
rng = np.random.default_rng(20261127)
start = UTCDateTime("2026-11-27T01:02:03Z")


def case(name, data, sps=100, sys_type=0, system_id="OBSV01", stream_id="ST01Z2", gain=None):
    tr = Trace(np.asarray(data, dtype=np.int32))
    tr.stats.sampling_rate = sps
    tr.stats.starttime = start
    kw = dict(format="GCF", stream_id=stream_id, system_id=system_id, sys_type=sys_type)
    if gain is not None:
        kw["gain"] = gain
    path = os.path.join(out, name + ".gcf")
    Stream([tr]).write(path, **kw)
    back = read(path, format="GCF")
    exp = {
        "system_id": system_id,
        "stream_id": stream_id,
        "sample_rate": sps,
        "traces": [
            {"start_ns": int(t.stats.starttime.ns), "samples": [int(v) for v in t.data]} for t in back
        ],
    }
    with open(os.path.join(out, name + ".json"), "w") as f:
        json.dump(exp, f)
    print(name, os.path.getsize(path), "bytes,", sum(len(t["samples"]) for t in exp["traces"]), "samples")


case("small-8bit", rng.integers(-100, 100, 1000).cumsum() % 50)
case("mid-16bit", rng.integers(-20000, 20000, 1200))
case("wide-32bit", rng.integers(-2**30, 2**30, 700))
case("extremes", [2**31 - 1, -2**31, 0, -1, 1, 2**31 - 1, -2**31, 5] * 25)
case("long-run", (1000 * np.sin(np.arange(30000) / 7.0)).astype(np.int32))
case("ext-sysid", rng.integers(-500, 500, 400), sys_type=1, system_id="OBSV1", gain=8)
case("dext-sysid", rng.integers(-500, 500, 400), sys_type=2, system_id="OBSV", gain=4)
case("rate-1hz", rng.integers(-500, 500, 120), sps=1)
case("rate-250hz", rng.integers(-500, 500, 2500), sps=250)
