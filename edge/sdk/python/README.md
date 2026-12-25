# Kaldera edge SDK for Python

Hand readings and files to the station agent from a Python program on the station. The agent keeps them through power
and link loss and uploads them; a call returns once the agent has them on disk. Standard library only.

```python
from datetime import datetime, timezone
from kaldera_edge import Batcher, Client, Observation, Segment

agent = Client()  # $KALDERA_AGENT_SOCKET, else /run/kaldera/agent.sock
with Batcher(agent) as batch:  # a background thread; keeps readings in order while the agent restarts
    batch.add(Observation("so2", datetime.now(timezone.utc), 0.42))
    with open("spectrum.bin", "rb") as f:
        agent.put_segment(Segment("FDSN:XX_ST01_SP_Y_S_P", t0, t1), f)  # streamed, not read into memory
    agent.report_health("so2-sensor", ok=True)  # at least every 2 minutes
```

`examples/sensor.py` is a complete program. The package is `kaldera_edge`, so it installs beside the platform SDK
(`kaldera`) without clashing: `pip install -e edge/sdk/python`.

The protocol is `contracts/openapi/agent.yaml`; the Go and Rust SDKs in `edge/sdk/` do the same things the same way.
Tests: `make python-check`; `tests/test_real_agent.py` runs against a real agent when `KALDERA_TEST_AGENT_SOCKET`
names its socket.
