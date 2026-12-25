"""Hand readings and files to the kaldera station agent from a program on the station.

The agent keeps them through power and link loss and uploads them; a call returns once the agent has them on disk.
Standard library only.

Example::

    from datetime import datetime, timezone
    from kaldera_edge import Batcher, Client, Observation

    agent = Client()  # $KALDERA_AGENT_SOCKET, else /run/kaldera/agent.sock
    with Batcher(agent) as batch:
        batch.add(Observation("so2", datetime.now(timezone.utc), 0.42))
    agent.report_health("so2-sensor", ok=True)
"""

from .batcher import Batcher, OnError
from .client import (
    DEFAULT_SOCKET,
    SOCKET_ENV,
    AgentError,
    Channel,
    Client,
    Observation,
    Segment,
    Station,
    rfc3339,
)

__all__ = [
    "DEFAULT_SOCKET",
    "SOCKET_ENV",
    "AgentError",
    "Batcher",
    "Channel",
    "Client",
    "Observation",
    "OnError",
    "Segment",
    "Station",
    "rfc3339",
]
