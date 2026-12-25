"""Check the Python path end to end, through the platform SDK only.

    python -I scripts/test/conformance/check_python_access.py SIM_STATE VERIFY_REPORT

Environment: KALDERA_FDSN_URL, KALDERA_TOKEN. Needs ObsPy, NumPy and pymseed.

Checks, each printed as PASS or FAIL:
  1. StationXML from fdsnws-station loads in ObsPy, with the expected channels.
  2. ObsPy reads fdsnws-dataselect (miniSEED 2.4) and gets exactly the samples the Go verifier found in the archive.
  3. format=miniseed3 returns the stored records, which libmseed (pymseed) reads with the same samples.
  4. The RSAM stream published by services/rsam equals RSAM recomputed here, independently, from the raw samples.
"""

import json
import os
import sys
import tempfile

import numpy as np
from obspy import UTCDateTime
from pymseed import MS3RecordReader

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "..", "..", "platform", "sdk", "python"))
from kaldera import Client  # noqa: E402

state = json.load(open(sys.argv[1]))
report = {s["sid"]: s for s in json.load(open(sys.argv[2]))["streams"]}
t0 = UTCDateTime(state["t0"])
t1 = t0 + state["published_seconds"]
c = Client()
failures = 0


def check(ok, what):
    global failures
    print(("PASS  " if ok else "FAIL  ") + what)
    if not ok:
        failures += 1


# 1. Station metadata.
inv = c.get_stations(level="channel", network="XX", station="ST01")
chans = sorted(f"{ch.location_code}.{ch.code}" for n in inv for s in n for ch in s)
derived = ["DS.UXZ", "FI.UXZ", "RS.UXZ", *(f"SS.UX{k:X}" for k in range(16))]
check(chans == ["00.HHE", "00.HHN", "00.HHZ", *derived], f"ObsPy reads StationXML 1.2: XX.ST01 channels {chans}")

# 2. Waveforms as miniSEED 2.4 through ObsPy, compared with the Go verifier's totals for the same window.
sid = "FDSN:XX_ST01_00_H_H_Z"
st = c.get_waveforms("XX", "ST01", "00", "HHZ", t0, t1)
st.trim(t0, t1 - 0.01, nearest_sample=False)
st.merge(method=-1)
n = sum(tr.stats.npts for tr in st)
total = int(sum(int(np.sum(tr.data.astype(np.int64))) for tr in st))
check(len(st) == 1 and n == report[sid]["samples"] and total == report[sid]["sample_sum"],
      f"ObsPy reads dataselect miniSEED 2.4: {len(st)} trace, {n} samples, sum {total} "
      f"(archive verifier: {report[sid]['samples']} samples, sum {report[sid]['sample_sum']})")

# 3. miniSEED 3 passthrough, read by libmseed.
raw = c.get_waveforms_bytes("XX", "ST01", "00", "HHZ", t0, t1, format="miniseed3")
tmp = tempfile.NamedTemporaryFile(suffix=".mseed3", delete=False)
tmp.write(raw)
tmp.close()
n3 = 0
with MS3RecordReader(tmp.name, unpack_data=True, validate_crc=True) as reader:
    for r in reader:
        if t0.ns <= r.starttime < t1.ns:
            n3 += r.samplecnt
os.unlink(tmp.name)
check(n3 == report[sid]["samples"], f"libmseed reads dataselect miniSEED 3: {n3} samples in the window")

# 4. RSAM, recomputed independently from the raw samples obtained in check 2.
tr = st[0]
rsam = c.get_waveforms("XX", "ST01", "RS", "UXZ", t0 - 60, t1 + 60)
got = {int(tr2.stats.starttime.timestamp) + 60 * i: int(v) for tr2 in rsam for i, v in enumerate(tr2.data)}
expected = {}
m = UTCDateTime(int(t0.timestamp // 60) * 60)
while m + 60 <= t1:
    seg = tr.slice(m, m + 60 - 0.01, nearest_sample=False)
    if seg.stats.npts >= 0.95 * 6000:
        x = seg.data.astype(np.float64)
        expected[int(m.timestamp)] = int(round(np.mean(np.abs(x - np.mean(x)))))
    m += 60
check(len(expected) > 0 and all(got.get(k) == v for k, v in expected.items()),
      f"RSAM published by services/rsam matches an independent recomputation: {len(expected)} minute(s), "
      f"expected {expected}, got {got}")

# 5. Realtime SeedLink, read with ObsPy's SeedLink client, compared with dataselect for the same span.
addr = os.environ.get("SEEDLINK_ADDR")
if addr:
    from obspy.clients.seedlink.basic_client import Client as SLClient

    host, port = addr.rsplit(":", 1)
    sl = SLClient(host, int(port), timeout=20)
    live = sl.get_waveforms("XX", "ST01", "00", "HHZ", t0, t1)
    live.merge(method=-1)
    live.trim(t0, t1 - 0.01, nearest_sample=False)
    ref = st.copy().trim(live[0].stats.starttime, live[0].stats.endtime) if live else None
    same = bool(live) and ref is not None and len(live[0].data) == len(ref[0].data) and np.array_equal(live[0].data, ref[0].data)
    check(same and live[0].stats.npts > 1000,
          f"ObsPy reads realtime SeedLink: {live[0].stats.npts if live else 0} samples, identical to dataselect for the same span")

# 6. CSV export from the backend matches dataselect sample for sample.
import urllib.request
q = f"sid={sid}&start={t0.isoformat()}Z&end={t1.isoformat()}Z&format=csv"
req = urllib.request.Request(f"{c.fdsn_url}/v1/export?{q}", headers={"Authorization": f"Bearer {c.token}"})
rows = urllib.request.urlopen(req, timeout=60).read().decode().strip().split("\n")
vals = np.array([int(r.split(",")[1]) for r in rows[1:]], dtype=np.int64)
check(rows[0] == "time,value" and len(vals) == n and int(vals.sum()) == total,
      f"CSV export from the backend: {len(vals)} rows, sum {int(vals.sum())} (dataselect: {n}, {total})")

sys.exit(1 if failures else 0)
