"""Generate miniSEED 3 conformance vectors with libmseed (pymseed), independent of our Go code.

Writes shared/mseed3/testdata/<name>.mseed3 and <name>.json (header fields and samples).
Run when vectors change:  python -I scripts/test/conformance/gen_mseed3_vectors.py <repo root>
Needs: pymseed, numpy.
"""
import json
import os
import sys

import numpy as np
from pymseed import DataEncoding, MS3Record, timestr2nstime

root = sys.argv[1]
out = os.path.join(root, "shared", "mseed3", "testdata")
os.makedirs(out, exist_ok=True)
rng = np.random.default_rng(331)


def case(name, data, encoding, start="2026-11-27T01:02:03.123456789Z", rate=100.0, flags=0):
    r = MS3Record(reclen=1 << 20, encoding=encoding)
    r.sourceid = "FDSN:XX_STN01_00_H_H_Z"
    r.samprate = rate
    r.starttime = timestr2nstime(start)
    r.pubversion = 1
    r.flags = flags
    recs = list(r.generate([int(v) for v in data], "i"))
    assert len(recs) == 1, name
    with open(os.path.join(out, name + ".mseed3"), "wb") as f:
        f.write(recs[0])
    exp = {"sid": r.sourceid, "start_ns": int(timestr2nstime(start)), "rate": rate, "flags": flags,
           "encoding": int(encoding), "samples": [int(v) for v in data]}
    with open(os.path.join(out, name + ".json"), "w") as f:
        json.dump(exp, f)
    print(name, len(recs[0]), "bytes")


case("steim2-small", rng.integers(-7, 8, 1000).cumsum(), DataEncoding.STEIM2)
case("steim2-mixed", np.concatenate([rng.integers(-2**28, 2**28, 50), rng.integers(-3, 3, 300).cumsum()]), DataEncoding.STEIM2, flags=4)
case("steim2-seismic", (20000 * np.sin(np.arange(3000) / 13.0) + rng.normal(0, 50, 3000)).astype(np.int32), DataEncoding.STEIM2)
case("steim1-mixed", rng.integers(-40000, 40000, 500), DataEncoding.STEIM1)
case("int32-extremes", [2**31 - 1, -2**31, 0, -1, 1] * 20, DataEncoding.INT32)
case("steim2-one", [123456], DataEncoding.STEIM2)
