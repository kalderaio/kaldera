"""Onset refinement: the STA/LTA trigger is late on an emergent arrival; the AIC picker (Maeda 1985) finds where
the signal's statistics change, on the band-passed samples around the trigger. Locations depend on it."""

from __future__ import annotations

from collections import deque

import numpy as np

BEFORE_S, AFTER_S = 3.0, 1.0  # the window searched around a trigger
KEEP_S = 60.0  # filtered history kept per channel


class History:
    """The last KEEP_S seconds of one channel's band-passed samples."""

    def __init__(self, rate: float) -> None:
        self.rate = rate
        self.chunks: deque[tuple[float, np.ndarray]] = deque()

    def add(self, start: float, y: np.ndarray) -> None:
        """Append a record's filtered samples; drop what is older than KEEP_S."""
        self.chunks.append((start, y.copy()))
        end = start + len(y) / self.rate
        while self.chunks and self.chunks[0][0] + len(self.chunks[0][1]) / self.rate < end - KEEP_S:
            self.chunks.popleft()

    def clear(self) -> None:
        """Forget everything, after a gap."""
        self.chunks.clear()

    def window(self, t0: float, t1: float) -> tuple[float, np.ndarray] | None:
        """The contiguous samples in [t0, t1), and the time of the first; None if the history does not cover it."""
        parts: list[np.ndarray] = []
        first = None
        for start, y in self.chunks:
            end = start + len(y) / self.rate
            if end <= t0 or start >= t1:
                continue
            i0 = max(0, int(np.ceil((t0 - start) * self.rate - 1e-9)))
            i1 = min(len(y), int(np.ceil((t1 - start) * self.rate - 1e-9)))
            if first is None:
                first = start + i0 / self.rate
            parts.append(y[i0:i1])
        if first is None or first > t0 + 1 / self.rate:
            return None
        x = np.concatenate(parts)
        return first, x


def aic_index(x: np.ndarray) -> int:
    """The sample where AIC(k) = k log var(x[:k]) + (n-k-1) log var(x[k:]) is least: the onset."""
    n = len(x)
    if n < 10:
        return n // 2
    c1, c2 = np.cumsum(x), np.cumsum(x * x)
    k = np.arange(2, n - 2)
    v1 = c2[k - 1] / k - (c1[k - 1] / k) ** 2
    m = n - k
    v2 = (c2[-1] - c2[k - 1]) / m - ((c1[-1] - c1[k - 1]) / m) ** 2
    eps = 1e-12 * (np.var(x) + 1e-30)
    aic = k * np.log(np.maximum(v1, eps)) + (n - k - 1) * np.log(np.maximum(v2, eps))
    return int(k[np.argmin(aic)])


def refine(history: History, trigger: float) -> float:
    """The onset near a trigger time, or the trigger itself when the history does not cover the window."""
    w = history.window(trigger - BEFORE_S, trigger + AFTER_S)
    if w is None:
        return trigger
    start, x = w
    return start + aic_index(x) / history.rate
