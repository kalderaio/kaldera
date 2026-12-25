#!/usr/bin/env python3
"""Acceptance: the platform's samples equal Scream!'s own GCF files, decoded independently with ObsPy.

Every GCF file under --gcf is read with ObsPy's GCF reader (not the platform's Go decoder). Each trace is mapped to
its FDSN SID through the gateway mapping file (system_id, stream_id), and the same span is read from the platform
through FDSN dataselect with the Python SDK. The check passes only when every sample and every start time agrees.

Usage:
  gcf_exactness.py --gcf DIR --map scream-map.json [--fdsn URL] [--token TOKEN] [--report out.json]
  gcf_exactness.py --mseed DIR [--fdsn URL] [--token TOKEN] [--report out.json]

--mseed compares miniSEED files instead (the oracle: what the SeisComP Scream! plugin archived), matched by their own
network, station, location and channel codes.

Exit status 0 when every mapped trace matches exactly, 1 otherwise. Unmapped streams are listed, not checked.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from dataclasses import asdict, dataclass, field
from pathlib import Path

import numpy as np
from obspy import Trace, read

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "platform" / "sdk" / "python"))
from kaldera import Client, NoDataError


@dataclass
class StreamResult:
    """Totals for one SID."""

    sid: str
    traces: int = 0
    samples: int = 0
    matched: int = 0
    missing: int = 0
    different: int = 0
    time_offsets: int = 0
    first_problem: str = ""


@dataclass
class Report:
    """The whole check."""

    ok: bool = True
    files: int = 0
    streams: list[StreamResult] = field(default_factory=list)
    unmapped: list[str] = field(default_factory=list)


def load_map(path: str) -> dict[tuple[str, str], str]:
    """(system_id, stream_id) -> SID, for mapped entries."""
    with open(path) as f:
        entries = json.load(f)["streams"]
    return {(e["system_id"], e["stream_id"]): e["sid"] for e in entries if e.get("sid")}


def split_sid(sid: str) -> tuple[str, str, str, str]:
    """FDSN:NET_STA_LOC_B_S_SS -> (net, sta, loc, cha)."""
    net, sta, loc, band, source, sub = sid.removeprefix("FDSN:").split("_")
    return net, sta, loc, band + source + sub


def check_trace(client: Client, sid: str, tr: Trace, res: StreamResult) -> None:
    """Compare one contiguous GCF trace with the platform's samples over the same span."""
    net, sta, loc, cha = split_sid(sid)
    want = np.asarray(tr.data, dtype=np.int64)
    res.traces += 1
    res.samples += len(want)
    t0, t1 = tr.stats.starttime, tr.stats.endtime
    try:
        st = client.get_waveforms(net, sta, loc, cha, t0, t1 + tr.stats.delta)
    except NoDataError:
        res.missing += len(want)
        res.first_problem = res.first_problem or f"no data at {t0}"
        return
    st = st.select(network=net, station=sta, location=loc, channel=cha)
    st.merge(method=1)  # gaps become masked samples
    st.trim(t0, t1, nearest_sample=False)
    if len(st) != 1:
        res.missing += len(want)
        res.first_problem = res.first_problem or f"{len(st)} traces for {t0}..{t1}"
        return
    got_tr = st[0]
    offset = abs(got_tr.stats.starttime - t0)
    if offset > tr.stats.delta / 100:
        res.time_offsets += 1
        res.first_problem = res.first_problem or f"start {got_tr.stats.starttime} != {t0}"
    got = np.ma.asarray(got_tr.data)
    n = min(len(got), len(want))
    res.missing += len(want) - n
    present = ~np.ma.getmaskarray(got[:n])
    res.missing += int((~present).sum())
    diff = present & (np.ma.getdata(got[:n]).astype(np.int64) != want[:n])
    res.different += int(diff.sum())
    res.matched += int((present & ~diff).sum())
    if diff.any() and not res.first_problem:
        i = int(np.argmax(diff))
        res.first_problem = f"sample {i} at {t0 + i * tr.stats.delta}: {int(got[i])} != {int(want[i])}"


def main() -> int:
    """Run the check and print the report."""
    p = argparse.ArgumentParser(description=(__doc__ or "").split("\n")[0])
    src = p.add_mutually_exclusive_group(required=True)
    src.add_argument("--gcf", help="directory of GCF files (searched recursively)")
    src.add_argument("--mseed", help="directory of miniSEED files from another system (searched recursively)")
    p.add_argument("--map", help="gateway mapping file (required with --gcf)")
    p.add_argument("--fdsn", default=os.environ.get("KALDERA_FDSN_URL", "http://localhost:8088"))
    p.add_argument("--token", default=os.environ.get("KALDERA_TOKEN", ""))
    p.add_argument("--report", help="also write the report here")
    a = p.parse_args()

    if a.gcf and not a.map:
        p.error("--map is required with --gcf")
    mapping = load_map(a.map) if a.map else {}
    client = Client(fdsn_url=a.fdsn, token=a.token, timeout=120)
    rep = Report()
    results: dict[str, StreamResult] = {}
    unmapped: set[str] = set()
    files = sorted(Path(a.gcf).rglob("*.gcf")) if a.gcf else sorted(f for f in Path(a.mseed).rglob("*") if f.is_file())
    for path in files:
        rep.files += 1
        for tr in read(str(path), format="GCF" if a.gcf else None):
            if a.gcf:
                key = (tr.stats.gcf.system_id, tr.stats.gcf.stream_id)
                sid = mapping.get(key)
                if sid is None:
                    unmapped.add("/".join(key))
                    continue
            else:
                st = tr.stats
                cha = st.channel
                sid = f"FDSN:{st.network}_{st.station}_{st.location}_{cha[0]}_{cha[1]}_{cha[2]}"
            check_trace(client, sid, tr, results.setdefault(sid, StreamResult(sid=sid)))
    rep.streams = sorted(results.values(), key=lambda r: r.sid)
    rep.unmapped = sorted(unmapped)
    rep.ok = bool(rep.streams) and all(r.missing == 0 and r.different == 0 and r.time_offsets == 0 for r in rep.streams)
    out = json.dumps(asdict(rep), indent=2)
    print(out)
    if a.report:
        Path(a.report).write_text(out + "\n")
    return 0 if rep.ok else 1


if __name__ == "__main__":
    sys.exit(main())
