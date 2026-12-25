"""The data API (telemetry readings, segment files such as GNSS RINEX and camera frames) and the registry."""

from __future__ import annotations

import json
import urllib.parse
from collections.abc import Iterable, Iterator
from datetime import datetime
from typing import TYPE_CHECKING, Any, Literal, TypedDict

if TYPE_CHECKING:
    from .client import TimeLike

__all__ = ["Reading", "SegmentFile", "SegmentStream", "SegmentUsage"]


class Reading(TypedDict):
    """One telemetry reading."""

    station_id: str
    channel_id: str
    seq: int
    time: datetime
    value: float
    unit: str
    quality: int


class SegmentFile(TypedDict):
    """One file of a segment stream: a RINEX file, a camera still or clip, a spectrum."""

    sid: str
    start: datetime
    end: datetime
    format: str
    size: int
    sha256: str
    producer: str


class SegmentStream(TypedDict):
    """A segment stream the token may read, with what it holds. latest is None before the first file."""

    sid: str
    station: str
    kind: str
    format: str
    segment_seconds: int
    sensor: str
    files: int
    bytes: int
    files_24h: int
    bytes_24h: int
    latest: dict[str, Any] | None


class SegmentUsage(TypedDict):
    """Files and bytes of one stream in a window; buckets only when asked for."""

    sid: str
    files: int
    bytes: int
    buckets: list[dict[str, Any]]


def _time(s: str) -> datetime:
    # Python before 3.11 reads neither "Z" nor more than six fraction digits.
    s = s.replace("Z", "+00:00")
    head, _, tz = s.partition("+")
    if "." in head:
        whole, frac = head.split(".", 1)
        head = f"{whole}.{frac[:6]}"
    return datetime.fromisoformat(f"{head}+{tz}" if tz else head)


class DataMixin:
    """Methods of Client for the data API and the registry."""

    data_url: str
    registry_url: str

    def _request(
        self, method: str, url: str, body: bytes | None = None, headers: dict[str, str] | None = None
    ) -> bytes:
        raise NotImplementedError

    def _data(self, path: str, query: Iterable[tuple[str, str]]) -> Any:  # noqa: ANN401 (JSON)
        q = urllib.parse.urlencode(list(query))
        return json.loads(self._request("GET", f"{self.data_url}{path}?{q}"))

    # --- telemetry -------------------------------------------------------------------------------

    def observations(
        self, station: str, channel: str, start: TimeLike, end: TimeLike, limit: int = 1000
    ) -> list[Reading]:
        """Readings of one channel in [start, end), oldest first, at most limit (up to 10 000)."""
        from .client import rfc3339

        out = self._data(
            "/v1/observations",
            [
                ("station", station),
                ("channel", channel),
                ("from", rfc3339(start)),
                ("to", rfc3339(end)),
                ("limit", str(limit)),
            ],
        )
        return [
            Reading(
                station_id=o["station_id"],
                channel_id=o["channel_id"],
                seq=int(o["seq"]),
                time=_time(o["time"]),
                value=float(o["value"]),
                unit=o.get("unit", ""),
                quality=int(o.get("quality", 0)),
            )
            for o in out.get("items") or []
        ]

    def export_observations(self, station: str, channel: str, start: TimeLike, end: TimeLike) -> bytes:
        """Every reading of one channel in [start, end) as CSV, with no row limit (at most 366 days)."""
        from .client import rfc3339

        q = urllib.parse.urlencode(
            {"station": station, "channel": channel, "from": rfc3339(start), "to": rfc3339(end), "format": "csv"}
        )
        return self._request("GET", f"{self.data_url}/v1/observations/export?{q}")

    # --- segment files ----------------------------------------------------------------------------

    def segment_streams(self, kinds: Iterable[str] = ()) -> list[SegmentStream]:
        """The segment streams the token may read (kinds: image, video, file, spectrum; empty for all)."""
        q = [("kind", ",".join(kinds))] if kinds else []
        out: list[SegmentStream] = []
        for s in self._data("/v1/segments/streams", q).get("streams") or []:
            out.append(
                SegmentStream(
                    sid=s["sid"],
                    station=s["station"],
                    kind=s["kind"],
                    format=s["format"],
                    segment_seconds=int(s["segment_seconds"]),
                    sensor=s.get("sensor", ""),
                    files=int(s["files"]),
                    bytes=int(s["bytes"]),
                    files_24h=int(s["files_24h"]),
                    bytes_24h=int(s["bytes_24h"]),
                    latest=s.get("latest"),
                )
            )
        return out

    def segments(
        self,
        sids: str | Iterable[str],
        start: TimeLike,
        end: TimeLike,
        order: Literal["asc", "desc"] = "asc",
        page_size: int = 1000,
    ) -> Iterator[SegmentFile]:
        """Files of one or more streams (at most 50) starting in [start, end), fetched a page at a time."""
        from .client import rfc3339

        ids = [sids] if isinstance(sids, str) else list(sids)
        lo, hi = rfc3339(start), rfc3339(end)
        seen: set[tuple[str, str]] = set()
        while True:
            q = [("sid", s) for s in ids] + [("from", lo), ("to", hi), ("order", order), ("limit", str(page_size))]
            out = self._data("/v1/segments", q)
            rows = out.get("segments") or []
            fresh = 0
            for r in rows:
                key = (r["sid"], r["sha256"])
                if key in seen:
                    continue
                seen.add(key)
                fresh += 1
                yield SegmentFile(
                    sid=r["sid"],
                    start=_time(r["start"]),
                    end=_time(r["end"]),
                    format=r["format"],
                    size=int(r["size"]),
                    sha256=r["sha256"],
                    producer=r.get("producer", ""),
                )
            if not out.get("more") or not rows or fresh == 0:
                return
            # The next page starts at the last start seen; files sharing it are on this page and skipped above.
            last = rows[-1]["start"]
            if order == "desc":
                hi = _next_ms(last)
            else:
                lo = last

    def segment_content(self, sid: str, sha256: str, thumbnail: bool = False) -> bytes:
        """One file's bytes, or a still's 480-pixel JPEG preview."""
        q: dict[str, str] = {"sid": sid, "sha256": sha256}
        if thumbnail:
            q["thumb"] = "1"
        return self._request("GET", f"{self.data_url}/v1/segments/content?{urllib.parse.urlencode(q)}")

    def segment_usage(
        self, sids: str | Iterable[str], start: TimeLike, end: TimeLike, bucket_s: int = 0
    ) -> list[SegmentUsage]:
        """Files and bytes per stream in [start, end); with bucket_s (3600 or more), also per bucket."""
        from .client import rfc3339

        ids = [sids] if isinstance(sids, str) else list(sids)
        q = [("sid", s) for s in ids] + [("from", rfc3339(start)), ("to", rfc3339(end))]
        if bucket_s:
            q.append(("bucket_s", str(bucket_s)))
        return [
            SegmentUsage(sid=u["sid"], files=int(u["files"]), bytes=int(u["bytes"]), buckets=u.get("buckets") or [])
            for u in self._data("/v1/segments/usage", q).get("streams") or []
        ]

    def segment_completeness(self, sid: str, start: TimeLike, end: TimeLike, interval_s: int = 3600) -> dict[str, Any]:
        """Expected intervals in [start, end), how many have a file, and the start of each missing one."""
        from .client import rfc3339

        q = [("sid", sid), ("from", rfc3339(start)), ("to", rfc3339(end)), ("interval_s", str(interval_s))]
        out: dict[str, Any] = self._data("/v1/segments/completeness", q)
        return out

    # --- registry --------------------------------------------------------------------------------

    def network(self) -> dict[str, Any]:
        """The registry's network document as the token may see it: places, instruments, assets, links."""
        out: dict[str, Any] = json.loads(self._request("GET", f"{self.registry_url}/v1/network"))
        return out


def _next_ms(iso: str) -> str:
    """The to bound that still includes a file starting at iso, whose sub-millisecond digits the API drops."""
    from datetime import timedelta

    t = _time(iso) + timedelta(milliseconds=1)
    return t.strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"
