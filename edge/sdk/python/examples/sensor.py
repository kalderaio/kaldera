"""An example program for a station: it reads an SO2 sensor every second, sends a spectrum file every five minutes,
and reports its own health, all through the local agent.

    cd edge/sdk/python && KALDERA_AGENT_SOCKET=../../../.state/demo/st01/agent.sock python3 examples/sensor.py

Replace read_so2 and spectrum with the real instrument; the rest is what any station program needs.
"""

from __future__ import annotations

import contextlib
import io
import math
import struct
import sys
import time
from datetime import datetime, timedelta, timezone

from kaldera_edge import AgentError, Batcher, Client, Observation, Segment

CHANNEL = "so2"
SID = "FDSN:XX_ST01_SP_Y_S_P"


def read_so2() -> float:
    return 0.4 + 0.1 * math.sin(time.time() / 60)


def spectrum() -> bytes:
    return b"".join(struct.pack("<f", math.exp(-(((i - 200) / 40) ** 2))) for i in range(512))


def refused(e: AgentError, obs: list[Observation]) -> None:
    print(f"{len(obs)} readings refused: {e}", file=sys.stderr)


def main() -> None:
    agent = Client()
    next_file = time.monotonic() + 300
    next_health = time.monotonic()
    with Batcher(agent, on_error=refused) as batch:
        while True:
            error = ""
            try:
                batch.add(Observation(CHANNEL, datetime.now(timezone.utc), read_so2()))
            except OSError as e:
                error = str(e)
            if time.monotonic() >= next_file:
                end = datetime.now(timezone.utc)
                try:
                    agent.put_segment(Segment(SID, end - timedelta(minutes=5), end), io.BytesIO(spectrum()))
                except AgentError as e:
                    print(f"spectrum not handed over; the next one follows: {e}", file=sys.stderr)
                next_file += 300
            if time.monotonic() >= next_health:
                ok = not error and batch.dropped == 0
                detail = error or ("readings dropped while the agent was away" if batch.dropped else "")
                with contextlib.suppress(AgentError):
                    agent.report_health("so2-sensor", ok, detail)
                next_health += 30
            time.sleep(1)


if __name__ == "__main__":
    main()
