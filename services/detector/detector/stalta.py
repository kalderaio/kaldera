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
SPLIT_RATIO = 0.0  # off
FAST_S, GAP_S, REFERENCE_S = 0.5, 0.3, 4.0  # a burst: the last FAST_S against REFERENCE_S before it, GAP_S between
SUDDEN_RATIO, JUST_BEFORE_S = 8.0, 1.0  # sudden: a burst also this much stronger than the last second before it
SUDDEN_SPLIT = 5.0  # what a sudden onset must exceed REFERENCE_S by, whatever split_ratio is
HOLD_S = 3.0  # a burst sooner than this after a trigger belongs to it (its S wave, or its own rise)
MAX_ON_S = 300.0  # a channel's trigger longer than this is ended, so a long tremor does not hold the detector


@dataclass(frozen=True)
class Tuning:
    """A volcano's detector settings: the band-pass, STA and LTA lengths, the trigger thresholds, merge_s and
    split_ratio. An event starting within merge_s of the last one's end is the same event: rockfalls swell and fade, so
    the default is long. A swarm's events follow each other closer than that: with split_ratio set, a burst that many
    times stronger than the seconds before it starts an event of its own, even while the last one still goes on."""

    band: tuple[float, float] = BAND
    sta_s: float = STA_S
    lta_s: float = LTA_S
    trigger_on: float = TRIGGER_ON
    trigger_off: float = TRIGGER_OFF
    merge_s: float = MERGE_S
    split_ratio: float = SPLIT_RATIO

    @staticmethod
    def from_settings(d: dict[str, Any]) -> Tuning:
        """From a volcano's detector settings (band_hz, sta_s, lta_s, trigger_on, trigger_off, merge_s, split_ratio)."""
        b = d.get("band_hz") or BAND
        return Tuning(
            band=(float(b[0]), float(b[1])),
            sta_s=float(d.get("sta_s") or STA_S),
            lta_s=float(d.get("lta_s") or LTA_S),
            trigger_on=float(d.get("trigger_on") or TRIGGER_ON),
            trigger_off=float(d.get("trigger_off") or TRIGGER_OFF),
            merge_s=float(d.get("merge_s") or MERGE_S),
            split_ratio=float(d.get("split_ratio") or SPLIT_RATIO),
        )


class Channel:
    """The running band-pass and STA/LTA of one channel; feed() returns the ratio for each sample.

    The LTA is frozen while triggered, so an emergent signal is measured against the noise before it, not itself.
    bursts says, for each sample of the last feed(), whether a sudden new arrival stands there (all False without a
    split_ratio). onsets are the times in it where the signal rose within a second, as an earthquake does and a rockfall
    does not, at most one per HOLD_S; they do not depend on split_ratio.
    """

    def __init__(self, rate: float, tuning: Tuning | None = None) -> None:
        self.rate = rate
        self.tuning = t = tuning or Tuning()
        self.sos = signal.butter(4, (t.band[0], min(t.band[1], 0.45 * rate)), btype="bandpass", fs=rate, output="sos")
        self.cs, self.cl = 1 / (t.sta_s * rate), 1 / (t.lta_s * rate)
        self.nlta = int(t.lta_s * rate)
        self.max_on = int(MAX_ON_S * rate)
        self.hold = int(HOLD_S * rate)
        self.windows = int(FAST_S * rate), int(GAP_S * rate), int(REFERENCE_S * rate)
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
        self.tail = np.zeros(0)  # the last seconds of energy, for the burst measure
        self.bursts = np.zeros(0, dtype=bool)
        self.onsets: list[float] = []
        self.last_onset = -np.inf
        if hasattr(self, "history"):
            self.history.clear()

    def _burst_levels(self, energy: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
        """For each sample, the mean energies of the last FAST_S, of the REFERENCE_S before it and of the JUST_BEFORE_S
        before it (the last two infinite until there are enough samples)."""
        nf, ng, nr = self.windows
        x = np.concatenate([self.tail, energy])
        c = np.concatenate([[0.0], np.cumsum(x)])
        end = np.arange(len(self.tail), len(x)) + 1
        fast, reference, just = np.zeros(len(energy)), np.full(len(energy), np.inf), np.full(len(energy), np.inf)
        ok = end >= nf + ng + nr
        e = end[ok]
        fast[ok] = (c[e] - c[e - nf]) / nf
        reference[ok] = (c[e - nf - ng] - c[e - nf - ng - nr]) / nr
        nj = int(JUST_BEFORE_S * self.rate)
        just[ok] = (c[e - nf - ng] - c[e - nf - ng - nj]) / nj
        self.tail = x[-(nf + ng + nr) :]
        return fast, reference, just

    def _onset(self, at: float) -> None:
        """Keep a sudden onset, once per HOLD_S."""
        if at - self.last_onset > HOLD_S:
            self.onsets.append(at)
            self.last_onset = at

    def feed(self, start: float, data: np.ndarray) -> np.ndarray:
        """The STA/LTA ratio for samples starting at start (Unix seconds); 0 while the LTA is filling."""
        period = 1 / self.rate
        if self.next_start is not None:
            if start < self.next_start - period / 2:
                self.bursts, self.onsets = np.zeros(0, dtype=bool), []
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
        energy = y * y
        found, never = np.zeros(len(y), dtype=bool), np.zeros(len(y), dtype=bool)
        fast, reference, just = self._burst_levels(energy)
        split = self.tuning.split_ratio
        over = fast > split * reference if split > 0 else never
        sudden = (fast > SUDDEN_SPLIT * reference) & (fast > SUDDEN_RATIO * just)
        self.onsets = []
        cs, cl, sta, lta = self.cs, self.cl, self.sta, self.lta
        for i, v in enumerate(energy):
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
            burst = False
            if over[i] or sudden[i]:
                loud = fast[i] > self.tuning.trigger_on * lta
                burst = loud and over[i]
                if loud and sudden[i]:
                    self._onset(start + i * period)
            if self.on_for < 0:
                if r > self.tuning.trigger_on:
                    self.on_for = 0
            else:
                self.on_for += 1
                if r < self.tuning.trigger_off or self.on_for > self.max_on:
                    self.on_for = -1
                elif burst and self.on_for > self.hold:
                    self.on_for = 0  # a new event: its own time to MAX_ON_S
            found[i] = burst
        self.bursts = found
        self.sta, self.lta = sta, lta
        self.next_start = start + len(x) * period
        return ratio
