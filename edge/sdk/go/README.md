# Kaldera edge SDK for Go

Hand readings and files to the station agent from a Go program on the station. The agent keeps them through power
and link loss and uploads them; a call returns once the agent has them on disk. Standard library only.

```go
import sdk "github.com/openkaldera/kaldera/edge/sdk/go"

agent := sdk.Dial("") // $KALDERA_AGENT_SOCKET, else /run/kaldera/agent.sock
batch := &sdk.Batcher{Client: agent}
go batch.Run(ctx) // groups readings, keeps them in order while the agent restarts
batch.Add(sdk.Observation{Channel: "so2", Time: time.Now(), Value: 0.42})
agent.PutSegment(ctx, sdk.Segment{SID: "FDSN:XX_ST01_SP_Y_S_P", Start: t0, End: t1}, f) // streamed
agent.ReportHealth(ctx, sdk.Health{Component: "so2-sensor", OK: true})            // at least every 2 minutes
```

`examples/sensor/` is a complete program:
`cd edge && KALDERA_AGENT_SOCKET=../.state/demo/st01/agent.sock go run ./sdk/go/examples/sensor`.

The package is part of the `edge` Go module. The protocol is `contracts/openapi/agent.yaml`; the Python and Rust SDKs
in `edge/sdk/` do the same things the same way. Tests: `cd edge && go test ./sdk/go/...`.
