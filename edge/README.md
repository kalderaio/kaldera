# edge

What runs in the field: the station agent on each station, and the gateway that brings the data of Scream! and
SeedLink servers into the platform. Both are single static Go binaries, managed by systemd and updated over the air.

Edge builds are versioned separately from the platform, with `edge-v*` tags.

## Programs

| Path | What it is |
|---|---|
| `cmd/agent/` | The station agent with the built-in drivers. |
| `cmd/gateway/` | The gateway: reads Scream! and SeedLink 3.1 servers and delivers their data to the platform as miniSEED 3. |
| `cmd/screamcap/` | Records a Scream! TCP stream for a site survey and checks what it recorded. |
| `cmd/screamsim/` | A Scream! server for development and tests, and the verifier for what reached the archive. |
| `cmd/slsim/` | A SeedLink 3.1 server with a synthetic signal, for development and tests. |
| `cmd/camsim/` | A simulated station camera for the demo. |
| `examples/customagent/` | The station agent with one more driver compiled in: the way to build your own. |

## Station agent

| Path | What it does |
|---|---|
| `stationagent/` | The agent's program, importable by a custom agent. |
| `driver/` | The interface every instrument protocol implements, and the driver registry. |
| `internal/drivers/` | Built-in drivers: `modbus` (tilt meters, weather stations, loggers), `sdi12` (sensors on an SDI-12 bus), `sim` (deterministic telemetry for tests and the demo). |
| `internal/agent/` | Runs one station: reads its drivers and takes readings and files from programs on the station. |
| `internal/buffer/` | The durable store-and-forward log that keeps data through power and link loss. |
| `internal/uplink/` | The client for the platform's front door, which advances the buffer only on success. |
| `internal/programs/` | Installs and supervises the signed programs a station's desired state names. |
| `internal/update/` | Installs new agent builds named by the desired state, and keeps the previous build to fall back to. |
| `internal/segments/` | Collects segment files, GNSS RINEX first. |
| `internal/logship/` | Sends the station's own log lines to the platform. |
| `internal/remoteaccess/` | Joins the private network for one requested remote-access session at a time. |

## Gateway

| Path | What it does |
|---|---|
| `internal/gateway/` | The acquisition layer: pluggable sources (Scream! GCF blocks, SeedLink miniSEED 2.4 records) in, miniSEED 3 records with FDSN source identifiers out. It resumes by sequence number and counts what the server no longer holds. |
| `internal/scream/` | The Scream! GCF protocol over TCP: the client the gateway uses and the server the simulator uses. |
| `internal/seedlink/` | SeedLink 3.1: the client the gateway uses and the server the simulator uses. |
| `internal/capture/` | Records a Scream! session to disk exactly as received, for the site survey. |
| `internal/linkprobe/` | Checks the links between the office and the field. |

The gateway's file names only the gateway, its sources (each a data server: id, kind, address) and local paths. The
stream mapping of each source, the canary and the link probes come from the registry as its desired state, through the
device service, and are applied without a restart; so is a SeedLink source's request (stations, selectors, begin time).
Source kinds: `scream` (GCF) and `seedlink` (SeedLink 3.1). See docs/edge/gateway.md.

## SDKs

`sdk/go`, `sdk/python` and `sdk/rust` let a program on a station hand readings and files to the local agent, which
keeps them through power and link loss.

## Build

```sh
GOOS=linux GOARCH=arm64 go build ./cmd/agent     # adjust GOARCH to the station hardware
GOOS=linux GOARCH=amd64 go build ./cmd/gateway
```

`internal/fakeplatform/` stands in for platform services in tests. The developer guides for the agent, the SDK, the
fleet and remote access are in the Developer app, under Edge.
