"""Reference for the PPSD test: ObsPy's PPSD on a synthetic channel, written as compact JSON.

Run offline where ObsPy is installed: python ppsd_ref.py > ppsd-obspy.json
The input is a 32-bit linear congruential sequence the Go test regenerates sample for sample.
"""
import json

import numpy as np
from obspy import Trace, UTCDateTime
from obspy.core.inventory.response import InstrumentSensitivity, PolesZerosResponseStage, Response, ResponseStage
from obspy.signal import PPSD

RATE, SECONDS, SEED = 20.0, 7500, 12345
W0 = 2 * np.pi
ZEROS = [0j, 0j]
POLES = [complex(-0.7071 * W0, 0.7071 * W0), complex(-0.7071 * W0, -0.7071 * W0)]
SENSOR, LOGGER = 100.0, 4e5


def lcg(n, state):
    out = np.empty(n, dtype=np.int32)
    for i in range(n):
        state = (1664525 * state + 1013904223) % 2**32
        out[i] = (state >> 20) - 2048
    return out


def norm_at(f):
    s = 2j * np.pi * f
    h = np.prod([s - z for z in ZEROS]) / np.prod([s - p for p in POLES])
    return 1 / abs(h)


norm = norm_at(5.0)
resp = Response(
    instrument_sensitivity=InstrumentSensitivity(SENSOR * LOGGER, 5.0, "M/S", "COUNTS"),
    response_stages=[
        PolesZerosResponseStage(1, SENSOR, 5.0, "M/S", "V", "LAPLACE (RADIANS/SECOND)", 5.0, ZEROS, POLES, normalization_factor=norm),
        ResponseStage(2, LOGGER, 5.0, "V", "COUNTS"),
    ],
)
start = UTCDateTime(2026, 3, 1)
tr = Trace(lcg(int(SECONDS * RATE), SEED).astype(np.float64))
tr.stats.network, tr.stats.station, tr.stats.location, tr.stats.channel = "XX", "ST01", "00", "HHZ"
tr.stats.sampling_rate, tr.stats.starttime = RATE, start

ppsd = PPSD(tr.stats, metadata=resp)
ppsd.add(tr)
values = np.array(ppsd.psd_values)
median = np.median(values, axis=0)
print(json.dumps({
    "rate": RATE, "seconds": SECONDS, "seed": SEED, "start": str(start),
    "sensor": SENSOR, "logger": LOGGER, "normalization_factor": norm, "poles": [[p.real, p.imag] for p in POLES],
    "segments": [str(t) for t in ppsd.times_processed],
    "periods": [round(float(p), 5) for p in ppsd.period_bin_centers],
    "median_db": [round(float(v), 2) for v in median],
}, separators=(",", ":")))
