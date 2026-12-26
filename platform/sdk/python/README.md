# Kaldera Python SDK

Read the platform's data and write results back from Python: waveforms as ObsPy objects, telemetry, segment files
(GNSS RINEX, camera stills and clips, spectra), the event catalogue, and the registry.

```python
from kaldera import Client

c = Client(token="...")  # or set KALDERA_TOKEN; in a platform notebook the token comes from JupyterHub
st = c.get_waveforms("XX", "ST01", "00", "HH?", "2026-11-28T00:00:00", "2026-11-28T01:00:00")
st.plot()
inv = c.get_stations(network="XX", level="response")
st.remove_sensitivity(inv)
```

| Area | Methods | Address (environment, local default) |
|---|---|---|
| Waveforms and stations | `get_waveforms`, `get_waveforms_bulk`, `get_waveforms_bytes`, `get_stations`, `get_stations_xml` | `KALDERA_FDSN_URL`, :8088 |
| Derived streams | `append` | `KALDERA_INGEST_URL`, :8081 |
| Event catalogue | `volcanoes`, `catalogues`, `list_events`, `get_event`, `create_event`, `update_event`, `delete_event`, `propose_event`, `copy_to_catalogue`, `post_automatic`, `put_origin`, `put_moment_tensor`, `post_picks`, `list_picks`, `hypocenters`, `put_measurements`, `set_classification`, `seismicity_statistics`, `event_changes` | `KALDERA_EVENTS_URL`, :8099 |
| Telemetry | `observations`, `export_observations` (CSV) | `KALDERA_DATA_URL`, :8085 |
| Segment files | `segment_streams`, `segments`, `segment_content`, `segment_usage`, `segment_completeness` | `KALDERA_DATA_URL`, :8085 |
| Registry | `network` | `KALDERA_REGISTRY_URL`, :8082 |
| Health | `report_heartbeat` | `KALDERA_HEALTH_URL`, :8095 |
| Alarms | `signal` | `KALDERA_ALARMS_URL`, :8119 |

The platform serves miniSEED 2.4 by default, so the result is a normal `obspy.Stream`. Ask for the stored
records with `get_waveforms_bytes(..., format="miniseed3")`.

Derived streams, such as RSAM, are published with `append(sid, start, sample_rate, samples)`. The stream must be
in the registry; the token's principal (`service:<name>`, with `KALDERA_PRODUCER` set to that name) must be a
writer of the stream. Publishing the same series twice stores it once.

Segment files are listed a page at a time as you iterate, newest first if you ask:

```python
for f in c.segments("FDSN:XX_ST01_CM_Y_I_V", start, end, order="desc"):
    jpeg = c.segment_content(f["sid"], f["sha256"], thumbnail=True)
```

Beside the client, for applications in `services/`:

| Module | What it does |
|---|---|
| `kaldera.runtime` | Health server (with `KALDERA_HEALTH_URL`, a heartbeat to the health service every 30 s), SeedLink input, archive replay, following the event catalogue. |
| `kaldera.service` | For a service with an HTTP API: routes and server (`http`), permissions asked of IAM (`authz`), changes recorded in the audit trail (`audit`), Postgres migrations (`migrate`) and connections (`postgres`), environment and logs (`process`). |
| `kaldera.settings` | `VolcanoSettings`: follows each volcano's settings, so a change in the console applies without a restart. |
| `kaldera.lease` | Leader election among replicas with a Kubernetes Lease (`LEADER_LEASE`; unset, the process always leads). |
| `kaldera.version` | The release, commit and build inputs a service reports. |

Install in a project: `pip install -e platform/sdk/python[obspy]`. The SDK itself uses only the standard library.

Every request the SDK sends is checked against the platform's OpenAPI specs in `contracts/openapi`
(`tests/test_contract.py`): its path, method and query parameters. A new public method must add a case there.
