"""One channel's running band-pass and recursive STA/LTA, with the long-term average frozen while triggered."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

import numpy as np
from scipy import signal

from .onset import History

BAND = (1.0, 15.0)
STA_S, LTA_S = 1.0, 30.0
TRIGGER_ON, TRIGGER_OFF = 3.5, 1.5
MERGE_S = 15.0
MAX_ON_S = 300.0  # a channel's trigger longer than this is ended, so a long tremor does not hold the detector


@dataclass(frozen=True)
class Tuning:
    """A volcano's detector settings: the band-pass, STA and LTA lengths, the trigger thresholds, and merge_s. An event
    starting within merge_s of the last one's end is the same event: rockfalls swell and fade, so the default is long;
    a swarm's events follow each other closer than that and need it short."""

    band: tuple[float, float] = BAND
    sta_s: float = STA_S
    lta_s: float = LTA_S
    trigger_on: float = TRIGGER_ON
    trigger_off: float = TRIGGER_OFF
    merge_s: float = MERGE_S

    @staticmethod
    def from_settings(d: dict[str, Any]) -> Tuning:
        """From a volcano's detector settings (band_hz, sta_s, lta_s, trigger_on, trigger_off, merge_s)."""
        b = d.get("band_hz") or BAND
        return Tuning(
            band=(float(b[0]), float(b[1])),
            sta_s=float(d.get("sta_s") or STA_S),
            lta_s=float(d.get("lta_s") or LTA_S),
            trigger_on=float(d.get("trigger_on") or TRIGGER_ON),
            trigger_off=float(d.get("trigger_off") or TRIGGER_OFF),
            merge_s=float(d.get("merge_s") or MERGE_S),
        )


class Channel:
    """The running band-pass and STA/LTA of one channel; feed() returns the ratio for each sample.

    The LTA is frozen while triggered, so an emergent signal is measured against the noise before it, not itself.
    """

    def __init__(self, rate: float, tuning: Tuning | None = None) -> None:
        self.rate = rate
        self.tuning = t = tuning or Tuning()
        self.sos = signal.butter(4, (t.band[0], min(t.band[1], 0.45 * rate)), btype="bandpass", fs=rate, output="sos")
        self.cs, self.cl = 1 / (t.sta_s * rate), 1 / (t.lta_s * rate)
        self.nlta = int(t.lta_s * rate)
        self.max_on = int(MAX_ON_S * rate)
        self.history = History(rate)
        self.reset()

    def reset(self) -> None:
        """Forget everything, after a gap."""
        self.zi = np.zeros((self.sos.shape[0], 2))
        self.sta, self.lta = 0.0, 1e-99
        self.seen = 0
        self.on_for = -1  # samples since the trigger went on; -1 when off
        self.mean: float | None = None
        self.next_start: float | None = None
        if hasattr(self, "history"):
            self.history.clear()

    def feed(self, start: float, data: np.ndarray) -> np.ndarray:
        """The STA/LTA ratio for samples starting at start (Unix seconds); 0 while the LTA is filling."""
        period = 1 / self.rate
        if self.next_start is not None:
            if start < self.next_start - period / 2:
                return np.zeros(0)  # out of order or a repeat
            if start > self.next_start + 1.5 * period:
                self.reset()
        x = data.astype(np.float64)
        if self.mean is None:
            self.mean = float(x.mean())
        x = x - self.mean
        y, self.zi = signal.sosfilt(self.sos, x, zi=self.zi)
        self.history.add(start, y)
        ratio = np.zeros(len(y))
        cs, cl, sta, lta = self.cs, self.cl, self.sta, self.lta
        for i, v in enumerate(y * y):
            if self.seen == 0:  # as ObsPy, the recursion starts at the second sample
                self.seen = 1
                continue
            sta = cs * v + (1 - cs) * sta
            if self.on_for < 0:
                lta = cl * v + (1 - cl) * lta
            self.seen += 1
            if self.seen <= self.nlta:
                continue
            r = sta / lta
            ratio[i] = r
            if self.on_for < 0:
                if r > self.tuning.trigger_on:
                    self.on_for = 0
            else:
                self.on_for += 1
                if r < self.tuning.trigger_off or self.on_for > self.max_on:
                    self.on_for = -1
        self.sta, self.lta = sta, lta
        self.next_start = start + len(x) * period
        return ratio
