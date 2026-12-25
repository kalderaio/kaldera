// Command customagent is the station agent with one more driver compiled in. Build your own the same way: register
// drivers in init, name the flavor, then call stationagent.Main. Its builds are signed and uploaded as that flavor,
// and its stations install only those.
//
//	AGENT_DRIVER=sim,counter STATION_ID=ST01 DEVICE_TOKEN=... go run ./examples/customagent
package main

import (
	"context"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/wire"
	"github.com/openkaldera/kaldera/edge/driver"
	"github.com/openkaldera/kaldera/edge/stationagent"
)

// counter reports how many seconds the station has been up, on channel "uptime".
type counter struct {
	station string
	start   time.Time
}

func (c *counter) Name() string                                   { return "counter" }
func (c *counter) Open(context.Context, driver.Config) error      { c.start = time.Now(); return nil }
func (c *counter) Configure(context.Context, driver.Config) error { return nil }
func (c *counter) Health(context.Context) (driver.Health, error)  { return driver.Health{OK: true}, nil }
func (c *counter) Close() error                                   { return nil }

func (c *counter) Read(context.Context) ([]driver.Frame, error) {
	now := time.Now().UTC()
	return []driver.Frame{{Priority: driver.PriorityTelemetry, Observation: wire.Observation{
		StationID: c.station, ChannelID: "uptime", Time: now, Value: now.Sub(c.start).Seconds(), Unit: "s",
	}}}, nil
}

func init() {
	driver.Register("counter", func(e driver.Env) (driver.Driver, error) { return &counter{station: e.StationID}, nil })
}

func main() {
	stationagent.Flavor = "counter"
	stationagent.Main()
}
