"""Python SDK for the kaldera platform.

Example::

    from kaldera import Client

    c = Client()  # reads KALDERA_* environment variables
    st = c.get_waveforms("XX", "ST01", "00", "HHZ", "2026-11-28T00:00:00", "2026-11-28T01:00:00")
    inv = c.get_stations(network="XX", level="channel")
    c.append("FDSN:XX_ST01_RS_U_X_Z", start, 1 / 60, [123, 130, 128])
"""

from .client import (
    AppendResult,
    Client,
    Event,
    NoData,
    NoDataError,
    PlatformError,
    TimeLike,
    fdsn_time,
    merge_automatic,
    parse_sid,
    rfc3339,
)
from .data import Reading, SegmentFile, SegmentStream, SegmentUsage
from .traces import channel_codes, first_channel, same_rate, steady

__all__ = [
    "AppendResult",
    "Client",
    "Event",
    "NoData",
    "NoDataError",
    "PlatformError",
    "Reading",
    "SegmentFile",
    "SegmentStream",
    "SegmentUsage",
    "TimeLike",
    "channel_codes",
    "fdsn_time",
    "first_channel",
    "merge_automatic",
    "parse_sid",
    "rfc3339",
    "same_rate",
    "steady",
]
__version__ = "0.2.0"
