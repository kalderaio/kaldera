"""Helpers for ObsPy streams that every application needs: digitizers whose reported rate drifts, and which channel of
a station to use."""

from __future__ import annotations

from collections.abc import Collection
from typing import Any

__all__ = ["RATE_TOLERANCE", "channel_codes", "first_channel", "same_rate", "steady"]

RATE_TOLERANCE = 5e-4  # relative: 99.95 to 100.05 Hz are the same channel at 100 Hz


def same_rate(a: float, b: float) -> bool:
    """Whether two reported sampling rates are one channel's nominal rate. Older digitizers report what their clock
    measured (99.9995 Hz), a little different from record to record."""
    return abs(a - b) <= RATE_TOLERANCE * max(a, b)


def steady(st: Any) -> Any:  # noqa: ANN401 (obspy.Stream)
    """Give the traces of each channel one sampling rate, in place, where they differ only by drift; returns st.

    ObsPy refuses to merge traces whose rates differ at all, and does not say whether there is a gap between them. Each
    trace keeps its start time, so the error is the drift within one trace: 0.3 ms per minute at 99.9995 Hz. A channel
    with one rate is left as it is, and a trace at a really different rate keeps it.
    """
    groups: dict[str, list[Any]] = {}
    for tr in st:
        groups.setdefault(tr.id, []).append(tr)
    for traces in groups.values():
        first = float(traces[0].stats.sampling_rate)
        if all(float(tr.stats.sampling_rate) == first for tr in traces):
            continue
        whole = float(round(first))
        rate = whole if whole > 0 and same_rate(first, whole) else first
        for tr in traces:
            if same_rate(float(tr.stats.sampling_rate), rate):
                tr.stats.sampling_rate = rate
    return st


def channel_codes(setting: str) -> tuple[str, ...]:
    """The codes of a channel setting in order of preference: "HHZ,EHZ" for a network of mixed sensors."""
    return tuple(c for c in (part.strip() for part in setting.split(",")) if c)


def first_channel(setting: str, present: Collection[str]) -> str | None:
    """The first code of the setting a station has, or None."""
    return next((c for c in channel_codes(setting) if c in present), None)
