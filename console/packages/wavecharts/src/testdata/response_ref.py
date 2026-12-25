"""Reference for the response removal tests: ObsPy's Trace.remove_response on synthetic counts.

Run offline where ObsPy is installed: python response_ref.py > response-obspy.json
The detrend and taper are done here as the console does them, so ObsPy runs with taper=False.
"""
import json
import math

import numpy as np
from obspy import Trace, UTCDateTime
from obspy.core.inventory.response import (
    CoefficientsTypeResponseStage,
    InstrumentSensitivity,
    PolesZerosResponseStage,
    Response,
)
from obspy.signal.invsim import paz_to_freq_resp

# ObsPy pads to 2n - 2 = 8192 points, as the console does for this length: the same frequency grid.
rate, n = 100.0, 4097
rng = np.random.default_rng(15)
t = np.arange(n) / rate
x = rng.normal(0, 300, n) + 4000 * np.exp(-(((t - 14) / 1.2) ** 2)) * np.sin(2 * np.pi * 3 * t) + 25 * t + 1200
x = np.round(x)

paz = dict(
    zeros=[0j, 0j],
    poles=[-0.037 + 0.037j, -0.037 - 0.037j, -222.1 + 222.1j, -222.1 - 222.1j],
    norm=98656.828,
    gain=754.3,
)
logger = 8e8 / 754.3
resp = Response(
    instrument_sensitivity=InstrumentSensitivity(8e8, 1.0, "M/S", "COUNTS"),
    response_stages=[
        PolesZerosResponseStage(1, paz["gain"], 1.0, "M/S", "V", "LAPLACE (RADIANS/SECOND)", 1.0, paz["zeros"], paz["poles"], normalization_factor=paz["norm"]),
        CoefficientsTypeResponseStage(2, logger, 1.0, "V", "COUNTS", "DIGITAL", numerator=[1.0], denominator=[], decimation_input_sample_rate=rate, decimation_factor=1, decimation_offset=0, decimation_delay=0.0, decimation_correction=0.0),
    ],
)

y = x - np.polyval(np.polyfit(np.arange(n), x, 1), np.arange(n))
ramp = int(n * 0.05)
w = 0.5 * (1 - np.cos(np.pi * np.arange(ramp) / ramp))
y[:ramp] *= w
y[n - ramp :] *= w[::-1]

pre_filt = [0.05, 0.1, 40.0, 45.0]
out = {"rate": rate, "pre_filt": pre_filt, "water_level": 60, "counts": [int(v) for v in x], "paz": {"zeros": [[0, 0], [0, 0]], "poles": [[p.real, p.imag] for p in paz["poles"]], "norm": paz["norm"], "gain": paz["gain"], "logger": logger}}
for name in ["VEL", "DISP", "ACC"]:
    tr = Trace(y.copy(), header={"sampling_rate": rate, "starttime": UTCDateTime(2026, 12, 1)})
    tr.stats.response = resp
    tr.remove_response(output=name, pre_filt=pre_filt, water_level=60, taper=False, zero_mean=False)
    out[name] = [float("%.6g" % v) for v in tr.data]

# A Wood-Anderson seismograph (Uhrhammer & Collins 1990: 2080, 0.8 s, 0.7 of critical) on ObsPy's displacement, in mm.
w0, h = 2 * math.pi / 0.8, 0.7
pole = complex(-h * w0, w0 * math.sqrt(1 - h * h))
resp_wa, _ = paz_to_freq_resp([pole, pole.conjugate()], [0j, 0j], 2080, 1 / rate, 8192, freq=True)
wa = np.fft.irfft(np.fft.rfft(out["DISP"], 8192) * resp_wa, 8192)[:n] * 1000
out["WA"] = [float("%.6g" % v) for v in wa]
print(json.dumps(out, separators=(",", ":")))
