"""Reference outputs for @openkaldera/wavecharts signal tools: SciPy iirnotch, lfilter, filtfilt and resample_poly,
and the detector service's STA/LTA (services/detector) on the same input.

Run from the repository root with a Python that has SciPy:
  python console/packages/wavecharts/src/testdata/signal_ref.py > console/packages/wavecharts/src/testdata/signal-ref.json
"""
import json
import os
import sys

import numpy as np
from scipy import signal

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "..", "..", ".."))
sys.path.insert(0, os.path.join(ROOT, "services", "detector"))
sys.path.insert(0, os.path.join(ROOT, "platform", "sdk", "python"))
from detector import stalta  # noqa: E402

r6 = lambda a: [round(float(v), 9) for v in a]  # noqa: E731

rng = np.random.default_rng(7)
n = 300
t = np.arange(n) / 100.0
x = 200 * np.sin(2 * np.pi * 3.0 * t) + 80 * np.sin(2 * np.pi * 50.0 * t / 2.5) + 500.0
x = np.round(x + 20 * rng.standard_normal(n))

notch = []
for f, q, fs in [(20.0, 30.0, 100.0), (50.0, 30.0, 200.0), (10.0, 5.0, 100.0)]:
    b, a = signal.iirnotch(f, q, fs)
    notch.append({"f": f, "q": q, "fs": fs, "b": b.tolist(), "a": a.tolist(), "lfilter": r6(signal.lfilter(b, a, x)), "filtfilt": r6(signal.filtfilt(b, a, x))})

resample = []
xr = x[:200]
for up, down, pad in [(2, 5, "constant"), (3, 1, "constant"), (1, 4, "mean"), (4, 5, "mean")]:
    resample.append({"up": up, "down": down, "padtype": pad, "y": r6(signal.resample_poly(xr, up, down, padtype=pad))})

def stalta_case(name, rate, seconds, tuning, max_on=None, seed=3):
    g = np.random.default_rng(seed)
    m = int(rate * seconds)
    tt = np.arange(m) / rate
    y = 40 * g.standard_normal(m) + 1200
    on = int(m * 0.55)
    burst = np.zeros(m)
    k = np.arange(m - on)
    burst[on:] = 900 * np.exp(-k / (rate * 2.0)) * np.sin(2 * np.pi * 6.0 * tt[: m - on])
    y = np.round(y + burst)
    if max_on is not None:
        stalta.MAX_ON_S = max_on
    ch = stalta.Channel(rate, stalta.Tuning(*tuning))
    ratio = ch.feed(1.7e9, y)
    stalta.MAX_ON_S = 300.0
    return {"name": name, "rate": rate, "tuning": list(tuning[0]) + list(tuning[1:]), "max_on_s": max_on or 300.0, "x": y.astype(int).tolist(), "ratio": r6(ratio)}

stalta_cases = [
    stalta_case("short", 20.0, 40, ((1.0, 8.0), 0.5, 5.0, 3.0, 1.5)),
    stalta_case("max-on", 25.0, 30, ((1.0, 15.0), 0.5, 4.0, 2.5, 0.2), max_on=2.0, seed=5),
]

json.dump({"generator": "scipy " + __import__("scipy").__version__, "x": x.astype(int).tolist(), "notch": notch, "resample": resample, "stalta": stalta_cases}, sys.stdout, separators=(",", ":"))
