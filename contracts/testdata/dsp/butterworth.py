"""SciPy reference for the Butterworth filters in platform/internal/dsp and console/packages/wavecharts.

Both check every case's causal output (butter(..., output="sos") with sosfilt). The console also checks the
zero-phase output (sosfiltfilt), its default pad length and the gain (sosfreqz); the platform only filters causally.
The sections are not kept: each implementation orders them and spreads the zeros its own way.
Run: python butterworth.py > butterworth.json
"""

import json
import sys

import numpy as np
import scipy
from scipy import signal

N = 300
CASES = [
    ("bp-0.5-15-100", "bandpass", 4, [0.5, 15.0], 100.0),
    ("bp-1-15-100", "bandpass", 4, [1.0, 15.0], 100.0),
    ("bp-1-15-50", "bandpass", 4, [1.0, 15.0], 50.0),
    ("bp-2-8-50-o3", "bandpass", 3, [2.0, 8.0], 50.0),
    ("hp-1-100", "highpass", 4, [1.0], 100.0),
    ("lp-10-100", "lowpass", 4, [10.0], 100.0),
    ("lp-5-100-o3", "lowpass", 3, [5.0], 100.0),
    ("lp-3-20-o5", "lowpass", 5, [3.0], 20.0),
]
FREQS = [0.1, 0.5, 1.0, 2.0, 5.0, 10.0, 15.0, 20.0, 24.0]


def sig(v: np.ndarray, digits: int = 10) -> list[float]:
    return [float(f"{a:.{digits}g}") for a in v.ravel()]


def main() -> None:
    rng = np.random.default_rng(15)
    t = np.arange(N) / 100.0
    x = 300 * np.sin(2 * np.pi * 2.0 * t) + 120 * np.sin(2 * np.pi * 22.0 * t) + 1000.0 + rng.normal(0.0, 200.0, N)
    x[150:160] += 4000.0
    x[60] += 20000.0
    x = np.round(x, 3)
    cases = []
    for name, btype, order, wn, fs in CASES:
        sos = signal.butter(order, wn if len(wn) > 1 else wn[0], btype=btype, fs=fs, output="sos")
        freqs = [f for f in FREQS if f < fs / 2]
        _, h = signal.sosfreqz(sos, worN=freqs, fs=fs)
        zeros = min(int((sos[:, 2] == 0).sum()), int((sos[:, 5] == 0).sum()))
        cases.append(
            {
                "name": name,
                "btype": btype,
                "order": order,
                "wn": wn,
                "fs": fs,
                "sosfilt": sig(signal.sosfilt(sos, x)),
                "sosfiltfilt": sig(signal.sosfiltfilt(sos, x)),
                "padlen": 3 * (2 * len(sos) + 1 - zeros),
                "freqs": freqs,
                "gain": sig(np.abs(h), 12),
            }
        )
    json.dump({"generator": f"scipy {scipy.__version__}", "x": x.tolist(), "cases": cases}, sys.stdout)
    sys.stdout.write("\n")


if __name__ == "__main__":
    main()
