"""Cross-check an SDS archive with libmseed (pymseed), independently of the Go decoder.

Reads every record with CRC validation, removes exact duplicates, and sums the samples of each stream whose
records start inside the simulation window. It compares the totals with the Go verifier's report and exits 1
on any difference.

    python -I scripts/test/conformance/crosscheck_archive.py ARCHIVE_DIR SIM_STATE VERIFY_REPORT
"""
import json
import os
import sys

from pymseed import MS3RecordReader

archive, state_path, report_path = sys.argv[1:4]
state = json.load(open(state_path))
report = json.load(open(report_path))

from datetime import datetime, timedelta, timezone

t0 = datetime.fromisoformat(state["t0"].replace("Z", "+00:00"))
t1 = t0 + timedelta(seconds=state["published_seconds"])
t0_ns = int(t0.timestamp()) * 10**9
t1_ns = int(t1.timestamp()) * 10**9

sums, counts, seen = {}, {}, set()
files = 0
for dirpath, _, names in os.walk(archive):
    for name in names:
        files += 1
        with MS3RecordReader(os.path.join(dirpath, name), unpack_data=True, validate_crc=True) as reader:
            for rec in reader:
                if rec.encoding == 0:  # text (log) records
                    continue
                key = (rec.sourceid, rec.starttime, rec.samplecnt, rec.crc)
                if key in seen:
                    continue
                seen.add(key)
                if not (t0_ns <= rec.starttime < t1_ns):
                    continue
                data = list(rec.datasamples)
                sums[rec.sourceid] = sums.get(rec.sourceid, 0) + sum(int(v) for v in data)
                counts[rec.sourceid] = counts.get(rec.sourceid, 0) + len(data)

bad = 0
checked = 0
for s in report["streams"]:
    if s["sid"].endswith("_L_Y_C"):
        continue  # canary windows are checked by the Go verifier only
    checked += 1
    got = (counts.get(s["sid"], 0), sums.get(s["sid"], 0))
    want = (s["samples"], s["sample_sum"])
    if got != want:
        bad += 1
        print(f"MISMATCH {s['sid']}: libmseed {got}, Go verifier {want}")
print(json.dumps({"files": files, "streams_checked": checked, "mismatches": bad}))
sys.exit(1 if bad or checked == 0 else 0)
