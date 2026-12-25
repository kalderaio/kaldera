from __future__ import annotations

import json
from datetime import datetime, timezone

from test_client import Handler, server  # noqa: F401 (the fixture)

from kaldera import Client

T0 = datetime(2026, 11, 29, 10, 0, tzinfo=timezone.utc)
T1 = datetime(2026, 11, 29, 11, 0, tzinfo=timezone.utc)


def client(url: str) -> Client:
    return Client(data_url=url, registry_url=url, token="tok", timeout=5)


def queue(*bodies: object) -> None:
    for b in bodies:
        Handler.queued.append((200, b if isinstance(b, bytes) else json.dumps(b).encode()))


def seg(sid: str, start: str, sha: str) -> dict[str, str]:
    return {"sid": sid, "start": start, "end": start, "format": "jpeg", "size": "1234", "sha256": sha}


def test_observations(server: str) -> None:  # noqa: F811
    queue(
        {
            "items": [
                {
                    "station_id": "ST01",
                    "channel_id": "so2",
                    "seq": 7,
                    "time": "2026-11-29T10:00:01.123456789Z",
                    "value": 0.4,
                    "unit": "ppm",
                }
            ]
        }
    )
    out = client(server).observations("ST01", "so2", T0, T1, limit=50)
    q = Handler.requests[0]["query"]
    assert Handler.requests[0]["path"] == "/v1/observations"
    assert q["station"] == ["ST01"] and q["limit"] == ["50"] and q["from"][0].startswith("2026-11-29T10:00:00")
    assert out[0]["time"] == datetime(2026, 11, 29, 10, 0, 1, 123456, tzinfo=timezone.utc)
    assert out[0]["seq"] == 7 and out[0]["quality"] == 0


def test_segments_page_without_losing_or_repeating(server: str) -> None:  # noqa: F811
    sid = "FDSN:XX_ST01_CM_Y_I_V"
    queue(
        {
            "segments": [seg(sid, "2026-11-29T10:59:30.000000Z", "c"), seg(sid, "2026-11-29T10:59:00.000000Z", "b")],
            "more": True,
        },
        {
            "segments": [seg(sid, "2026-11-29T10:59:00.000000Z", "b"), seg(sid, "2026-11-29T10:58:30.000000Z", "a")],
            "more": False,
        },
    )
    files = list(client(server).segments(sid, T0, T1, order="desc", page_size=2))
    assert [f["sha256"] for f in files] == ["c", "b", "a"]
    assert files[0]["size"] == 1234
    second = Handler.requests[1]["query"]
    # The next page includes the last start again (a file sharing it may be on the next page), minus what was seen.
    assert second["to"] == ["2026-11-29T10:59:00.001Z"] and second["order"] == ["desc"]


def test_segments_ask_for_several_streams(server: str) -> None:  # noqa: F811
    queue({"segments": [], "more": False})
    list(client(server).segments(["FDSN:XX_ST01_CM_Y_I_V", "FDSN:XX_ST01_CM_Y_I_T"], T0, T1))
    assert Handler.requests[0]["query"]["sid"] == ["FDSN:XX_ST01_CM_Y_I_V", "FDSN:XX_ST01_CM_Y_I_T"]


def test_segment_content_and_preview(server: str) -> None:  # noqa: F811
    queue(b"\xff\xd8jpeg", b"\xff\xd8thumb")
    c = client(server)
    assert c.segment_content("FDSN:XX_ST01_CM_Y_I_V", "ab") == b"\xff\xd8jpeg"
    assert c.segment_content("FDSN:XX_ST01_CM_Y_I_V", "ab", thumbnail=True) == b"\xff\xd8thumb"
    assert "thumb" not in Handler.requests[0]["query"] and Handler.requests[1]["query"]["thumb"] == ["1"]


def test_segment_streams_and_usage(server: str) -> None:  # noqa: F811
    stream = {"sid": "s", "station": "ST01", "kind": "image", "format": "jpeg", "segment_seconds": 30, "files": "3",
              "bytes": "9", "files_24h": 3, "bytes_24h": 9, "latest": None}  # fmt: skip
    queue(
        {"streams": [stream]},
        {"streams": [{"sid": "s", "files": 2, "bytes": 40, "buckets": [{"start": "x", "files": 2, "bytes": 40}]}]},
    )
    c = client(server)
    s = c.segment_streams(["image", "video"])
    assert Handler.requests[0]["query"]["kind"] == ["image,video"] and s[0]["files"] == 3 and s[0]["sensor"] == ""
    u = c.segment_usage("s", T0, T1, bucket_s=86400)
    assert Handler.requests[1]["query"]["bucket_s"] == ["86400"] and u[0]["bytes"] == 40 and len(u[0]["buckets"]) == 1


def test_network(server: str) -> None:  # noqa: F811
    queue({"sites": [{"id": "site-st01"}], "assets": []})
    assert client(server).network()["sites"][0]["id"] == "site-st01"
    assert Handler.requests[0]["path"] == "/v1/network"
