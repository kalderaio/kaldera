"""Against a running Go agent, when KALDERA_TEST_AGENT_SOCKET names its socket; skipped otherwise."""

from __future__ import annotations

import io
import os
from datetime import datetime, timedelta, timezone

import pytest

from kaldera_edge import AgentError, Client, Observation, Segment

SOCKET = os.environ.get("KALDERA_TEST_AGENT_SOCKET", "")


@pytest.mark.skipif(not SOCKET, reason="KALDERA_TEST_AGENT_SOCKET not set")
def test_hands_data_to_a_real_agent() -> None:
    agent = Client(SOCKET)
    st = agent.station()
    assert st.station_id
    channel = st.channels[0].id if st.channels else "so2"
    now = datetime.now(timezone.utc)
    assert agent.observe([Observation(channel, now + timedelta(seconds=i), i + 0.5) for i in range(3)]) == 3
    if st.channels:
        with pytest.raises(AgentError) as e:
            agent.observe([Observation("no-such-channel", now, 1)])
        assert (e.value.status, e.value.retryable) == (422, False)
    seg = Segment(f"FDSN:XX_{st.station_id}_SP_Y_S_P", now, now + timedelta(minutes=1))
    agent.put_segment(seg, io.BytesIO(b"python interop file"))
    agent.report_health("python-interop", ok=True)
    with pytest.raises(AgentError) as e:
        agent.report_health("driver:sim", ok=True)
    assert not e.value.retryable
