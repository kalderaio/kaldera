// Package driver defines the interface every instrument protocol implements.
// Vendor specifics stay inside an implementation; the rest of the agent only sees Frames.
package driver

import (
	"context"
	"errors"
	"io"

	"github.com/openkaldera/kaldera/contracts/go/wire"
)

// ErrNotImplemented marks a driver method that has not been written yet.
var ErrNotImplemented = errors.New("driver: not implemented")

// Priority orders frames in the uplink queue. Higher values go first.
// The uplink is FIFO for now; priority is recorded now so the queue can use it later.
type Priority int

const (
	PriorityBackfill  Priority = 0
	PriorityTelemetry Priority = 10 // weather, tilt, battery, health
	PriorityWaveform  Priority = 20 // high-rate seismic blocks
	PriorityAlert     Priority = 30 // seismic event triggers, threshold breaches
)

// Frame is one unit of canonical output from a driver.
type Frame struct {
	Priority    Priority
	Observation wire.Observation
}

// Health is a driver's self-report, used for the connectivity and SLO dashboards.
type Health struct {
	OK     bool
	Detail string
}

// Config holds driver settings from the station's desired state.
type Config map[string]string

// Driver is implemented once per protocol or device family.
type Driver interface {
	Name() string
	Open(ctx context.Context, cfg Config) error
	Configure(ctx context.Context, cfg Config) error
	Read(ctx context.Context) ([]Frame, error)
	Health(ctx context.Context) (Health, error)
	Close() error
}

// FirmwareUpdater is optional. Drivers for devices with their own firmware implement it.
// Updates go through the same signing and rollout rules as agent updates.
type FirmwareUpdater interface {
	Firmware(ctx context.Context, image io.Reader, version string) error
}
