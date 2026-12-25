// Package sim is a simulated instrument driver. It produces deterministic telemetry so the
// pipeline can be tested end to end without hardware.
//
// Each channel has a strictly increasing sequence number. Values are a pure function of the
// sequence number, so the driver keeps no state beyond the sequence. The agent recovers the
// sequence from its durable buffer after a restart.
package sim

import (
	"context"
	"hash/fnv"
	"math"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/wire"
	"github.com/openkaldera/kaldera/edge/driver"
)

// Channel is one simulated measurement.
type Channel struct {
	ID   string
	Unit string
}

// Options configure a simulated station.
type Options struct {
	StationID string
	Channels  []Channel
	// AnomalyEvery adds a 50 unit step to the first channel at every multiple of N. Zero disables it.
	AnomalyEvery uint64
}

// Driver is the simulated instrument.
type Driver struct {
	opt  Options
	last map[string]uint64
	now  func() time.Time
}

var _ driver.Driver = (*Driver)(nil)

// New returns a simulator that continues after the given last sequence per channel.
func New(opt Options, last map[string]uint64) *Driver {
	d := &Driver{opt: opt, last: make(map[string]uint64, len(opt.Channels)), now: time.Now}
	for _, c := range opt.Channels {
		d.last[c.ID] = last[c.ID]
	}
	return d
}

// Seqs returns the last sequence produced for each channel.
func (d *Driver) Seqs() map[string]uint64 {
	out := make(map[string]uint64, len(d.last))
	for k, v := range d.last {
		out[k] = v
	}
	return out
}

func (d *Driver) Name() string { return "sim" }

func (d *Driver) Open(ctx context.Context, cfg driver.Config) error { return nil }

func (d *Driver) Configure(ctx context.Context, cfg driver.Config) error { return nil }

func (d *Driver) Health(ctx context.Context) (driver.Health, error) {
	return driver.Health{OK: true, Detail: "simulated"}, nil
}

func (d *Driver) Close() error { return nil }

// Read produces one observation per channel, stamped with the current time.
func (d *Driver) Read(ctx context.Context) ([]driver.Frame, error) {
	t := d.now().UTC()
	out := make([]driver.Frame, 0, len(d.opt.Channels))
	for i, c := range d.opt.Channels {
		seq := d.last[c.ID] + 1
		d.last[c.ID] = seq
		out = append(out, driver.Frame{
			Priority: driver.PriorityTelemetry,
			Observation: wire.Observation{
				StationID: d.opt.StationID,
				ChannelID: c.ID,
				Seq:       seq,
				Time:      t,
				Value:     value(c.ID, seq, i, d.opt.AnomalyEvery),
				Unit:      c.Unit,
			},
		})
	}
	return out, nil
}

// DefaultChannels is the standard set for a volcano station.
func DefaultChannels() []Channel {
	return []Channel{
		{ID: "tilt-x", Unit: "urad"},
		{ID: "tilt-y", Unit: "urad"},
		{ID: "battery-v", Unit: "V"},
		{ID: "seismic-rms", Unit: "count"},
	}
}

// value is deterministic in (channel, seq): a slow wave, a faster ripple, and, on the first
// channel only, a 50 unit step at every multiple of anomalyEvery. The step is the anomaly to detect.
func value(channel string, seq uint64, index int, anomalyEvery uint64) float64 {
	phase := channelPhase(channel)
	x := float64(seq)
	v := 5*math.Sin(x/25+phase) + 2*math.Sin(x/3.7+phase)
	if index == 0 && anomalyEvery > 0 {
		v += 50 * float64(seq/anomalyEvery)
	}
	return math.Round(v*1000) / 1000
}

// channelPhase is a stable phase in [0, 2π) for each channel name.
func channelPhase(channel string) float64 {
	h := fnv.New32a()
	_, _ = h.Write([]byte(channel))
	return float64(h.Sum32()%628) / 100
}
