# The station agent

Code that runs on a station: reading an instrument the platform has no driver for, sending a custom file stream,
or doing work on the device before data leaves it. The station agent already does the hard part (a durable buffer
that survives power loss, sequence numbers, uploads that the platform must acknowledge, retries over a bad link,
heartbeats and the station's identity), so custom code only produces readings and files and hands them over.

There are two ways to do that, both native on the device.

| | A program on the station | A driver in the agent |
|---|---|---|
| What it is | Your own binary, in any language, talking to the agent over a Unix socket | Go code compiled into a custom agent binary |
| Use it when | You want your own process, language, release cycle or libraries | You want one binary and the agent's sampling clock |
| Go | `github.com/openkaldera/kaldera/edge/sdk/go` (package `sdk`) | `github.com/openkaldera/kaldera/edge/driver` and `edge/stationagent` |
| Rust | `edge/sdk/rust` (crate `kaldera-edge`) | Not possible |
| Python | `edge/sdk/python` (package `kaldera_edge`) | Not possible |
| Other languages | The local API (`contracts/openapi/agent.yaml`): HTTP and JSON over the socket. | Not possible |

Either way, everything after the hand-over is the agent's: readings are on disk before the call returns, and they
reach the platform once, in order, however long the link is down.

## A driver in the agent

A driver implements `driver.Driver` (open, read, health, close) and registers itself; a custom agent imports it,
names its flavor and calls `stationagent.Main`:

```go
func init() {
	driver.Register("counter", func(e driver.Env) (driver.Driver, error) { return &counter{station: e.StationID}, nil })
}

func main() {
	stationagent.Flavor = "counter"
	stationagent.Main()
}
```

The flavor keeps self-update from replacing a custom agent with one that lacks its drivers. The station reports it in
heartbeats and installs only builds signed for it. A rollout updates one flavor's stations, and the standard agent's
releases never reach a custom agent's stations. Sign and upload a custom agent's builds with `-flavor counter` (see
[Updating agents](fleet.md#updating-agents)). Leave `Flavor` unset only for an agent that is the standard one with nothing
added.

Run it with `AGENT_DRIVER=sim,counter` (any registered drivers, comma-separated; `none` for none). The agent reads
every driver once per sampling interval and writes what they return together. `edge/examples/customagent` is a
complete agent with one extra driver.

Instruments on Modbus or SDI-12 usually need no code: the built-in drivers map registers and sensors to channels from
a JSON file (`deploy/systemd/agent-driver.*.example.json`), named by `AGENT_DRIVER_CONFIG`.

- **Modbus** (`edge/internal/drivers/modbus`): TCP, or RTU through a serial-to-Ethernet converter (`rtu+tcp://`) or
  on a local port (`rtu:/dev/…`). Each channel is a point: slave, holding or input table, register, type (int16,
  uint16, int32, uint32, float32), word order and a linear conversion to engineering units. A device exception skips
  that point; a transport error closes the connection so the next read starts clean.
- **SDI-12** (`edge/internal/drivers/sdi12`): through an SDI-12 adapter (TCP or local serial), measuring with `aM!`
  (ending at the sensor's service request) or `aC!`, collecting with `aD0!`…`aD9!`, and mapping values to channels
  by index with a linear conversion.

The agent numbers each channel's readings itself, continuing from the sequences in its buffer, so drivers keep no
state. Readings for channels the station's desired state does not list are dropped and logged once. A driver that
cannot reach its instrument retries on every read and reports through its health; the agent keeps running. Neither
driver configures the serial line: the systemd unit runs `stty` on `AGENT_SERIAL_DEVICE` with
`AGENT_SERIAL_SETTINGS` before starting, as root, while the agent itself runs unprivileged.

Files written by a receiver or camera need no code either. `AGENT_SEGMENTS` names a JSON list of collectors, each a
segment stream and the directory to watch (`edge/internal/segments`). A file is uploaded once it has been unchanged
for 2 minutes, with its time range from its RINEX 3 long or RINEX 2 short name, else from the header's first and
last observation times. It is remembered as sent, by name and SHA-256, only after the platform stored it; a rewritten
file is sent again. Files stay where the receiver wrote them, so a link outage loses nothing.

## Build for the device

The agent and Go programs build as static binaries, with no C toolchain:

```sh
make edge-dist     # dist/edge/linux-arm64, linux-armv7, linux-armv6, linux-amd64
GOOS=linux GOARCH=arm GOARM=7 CGO_ENABLED=0 go build ./your/program
```

`make edge-dist` strips the symbol tables (`-s -w`) and leaves out the Tailscale features remote access does not use
(`EDGE_TAGS`, `ts_omit_*` build tags: Tailscale SSH, Taildrop, Kubernetes, AWS, log upload and more; `make
edge-tags` prints them). The linux/arm64 agent is about 18 MB instead of 31 MB. Build your own agent with the same
tags: `go build -trimpath -tags "$(make -s edge-tags)" -ldflags "-s -w" ./cmd/agent`.

Rust needs the target's standard library and a linker for it, for example with `rustup target add
aarch64-unknown-linux-musl` and a musl cross linker, or with `cross build --target aarch64-unknown-linux-musl`.

Your own module needs the kaldera modules; until they are published, build inside this repository's Go workspace.

## Run on the station

- The agent: `deploy/systemd/kaldera-agent.service`. It listens on `/run/kaldera/agent.sock`.
- For remote access, prepare the station's sshd with `deploy/station/prepare-station.sh`: see
  [Remote access](station-access.md).
- Your program, supervised and updated by the agent: see [Deploying programs](fleet.md#deploying-programs). This is the
  usual way.
- Your program, by hand: install it as `/usr/local/bin/<name>` and run `systemctl enable --now kaldera-program@<name>`
  (`deploy/systemd/kaldera-program@.service`). The unit puts it in the `kaldera-agent` group, which is what
  allows it to use the socket, and gives it the serial ports.

## How the agent talks to the platform

Everything is HTTPS with JSON, authenticated with the station's device token (device certificates on the office LAN
listeners). Every reading is in the disk buffer before it is sent and carries `(station_id, channel_id, seq)`, so a
retry is never stored twice.

| What | Request | Service |
|---|---|---|
| Readings, up to 500 a request | `POST /v1/batches` | ingest |
| Files (RINEX, camera stills and clips): the file's bytes with its type and SHA-256 | `POST /v1/segments:upload` | ingest |
| Heartbeat | `POST /v1/stations/{id}/heartbeat` | device |
| Desired state | `GET /v1/stations/{id}/desired-state` | device |
| Log lines | `POST /v1/logs/push` | logs |

The heartbeat's answer carries the desired state's version, so the agent fetches a new desired state at its next
heartbeat instead of waiting for its next poll. A command is never instant: it waits for that heartbeat.

The agent gzips JSON bodies of 512 bytes or more (`Content-Encoding: gzip`), which matters most on cellular and
satellite links; `AGENT_UPLINK_GZIP=off` turns it off. Every platform service accepts gzip bodies and refuses any
other encoding with 415. A handler's body limit applies to the decompressed bytes, and no body may decompress past
256 MiB. High-rate seismic waveforms do not pass through the agent: they arrive as miniSEED from the office gateways
([seismic.md](../seismology/seismic.md)). The uplink is behind one interface (`edge/internal/uplink`), so changing the
transport does not touch drivers, programs or the buffer.

## Station logs

With `AGENT_LOGS_URL` set to the platform's logs service, the agent sends the station's log lines there; the
console shows them in the Logs app and on the station's Logs tab. Without it nothing is sent.

What it sends:
- its own warnings and errors;
- its programs' warnings and errors: JSON or logfmt lines whose `level` is warn or above, and lines on stderr with
  no level;
- while an administrator has asked for full logs (the station's Logs tab, for up to 2 hours): every line at the
  chosen level (info or debug) and above. A program's stdout line with no level counts as info. The agent stops at
  the end time by its own clock, even if the platform is unreachable then.

A program that wants its lines filtered by level should write JSON (`{"level":"warn","msg":"..."}`) or logfmt
(`level=warn msg=...`). The local file `programs/<name>/log` keeps everything, as before.

Before a line leaves the station the agent replaces with `[REDACTED]`:
- `Bearer <token>`;
- the station's own `DEVICE_TOKEN`;
- the value of any key whose name contains `token`, `password`, `secret` or `key` (any case), in JSON
  (`"api_key": "..."`), logfmt or URLs (`password=...`) and free text (`secret: ...`).

This is best effort: a secret printed in another shape is sent as it is, so programs should not log secrets.

Lines are batched through their own buffer, so lines written while the link is down arrive later with their own
times. The logs service accepts a station's lines only with that station's own token (`logs.lines.push`), and stores
them in Loki labelled `service` (`agent` or `program:<name>`), `station` and `level`. A full-logs request (15 minutes
by default) is part of the station's desired state (`PUT /v1/stations/{id}/desired-state/logs`) with its end time.

| Variable | Default | |
| --- | --- | --- |
| `AGENT_LOGS_URL` | empty | The logs service, e.g. `https://platform.example/api/logs`. Empty sends nothing. |
| `AGENT_LOG_RATE` | 60 | Lines a minute, in bursts of up to 200. Lines over it are dropped and counted in one line. |
| `AGENT_LOG_FULL_RATE` | 600 | Lines a minute while full logs are asked for. |
| `AGENT_LOG_BUFFER` | 4194304 | Bytes of lines kept while the link is down, in `<DATA_DIR>/logbuffer`, apart from the data buffer; the oldest are dropped first. |

## Try it locally

`make demo` starts ST01's agent with its socket at `.state/demo/st01/agent.sock`:

```sh
cd edge && KALDERA_AGENT_SOCKET=../.state/demo/st01/agent.sock go run ./sdk/go/examples/sensor
cd edge/sdk/rust && KALDERA_AGENT_SOCKET=../../../.state/demo/st01/agent.sock cargo run --example sensor
cd edge/sdk/python && KALDERA_AGENT_SOCKET=../../../.state/demo/st01/agent.sock python3 examples/sensor.py
```

ST01 must be registered for the `so2` channel first, or its readings are refused.
