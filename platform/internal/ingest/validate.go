// Package ingest holds the rules that decide which uploaded observations are accepted.
package ingest

import (
	"errors"
	"fmt"
	"math"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/wire"
	"github.com/openkaldera/kaldera/platform/internal/stations"
	"github.com/openkaldera/kaldera/platform/internal/telemetry"
)

// Limits on what one batch may contain.
const (
	MaxItemsPerBatch = 10000
	MaxPastAge       = 30 * 24 * time.Hour
	MaxFutureSkew    = 5 * time.Minute
)

// Errors for whole-batch rejection. Item-level problems go to the dead-letter list instead.
var (
	ErrEmptyStation = errors.New("ingest: batch has no station_id")
	ErrTooLarge     = errors.New("ingest: batch exceeds item limit")
)

// Result splits a batch into accepted observations and dead letters.
type Result struct {
	Valid   []wire.Observation
	Invalid []telemetry.DeadLetter
}

// Validate checks every item against the registry and the time window.
// A bad item never blocks the rest of the batch; it becomes a dead letter with a reason.
func Validate(b wire.Batch, reg *stations.Registry, now time.Time) (Result, error) {
	if b.StationID == "" {
		return Result{}, ErrEmptyStation
	}
	if len(b.Items) > MaxItemsPerBatch {
		return Result{}, ErrTooLarge
	}

	var res Result
	for _, o := range b.Items {
		if reason := reject(o, b.StationID, reg, now); reason != "" {
			res.Invalid = append(res.Invalid, telemetry.DeadLetter{
				Reason:      reason,
				ReceivedAt:  now.UTC(),
				Observation: o,
			})
			continue
		}
		res.Valid = append(res.Valid, o)
	}
	return res, nil
}

func reject(o wire.Observation, station string, reg *stations.Registry, now time.Time) string {
	switch {
	case o.StationID != station:
		return "station mismatch: item " + o.StationID + " in batch for " + station
	case o.Seq == 0:
		return "seq must be positive"
	case math.IsNaN(o.Value) || math.IsInf(o.Value, 0):
		return "non-finite value"
	case o.Time.IsZero():
		return "missing timestamp"
	case o.Time.Before(now.Add(-MaxPastAge)) || o.Time.After(now.Add(MaxFutureSkew)):
		return fmt.Sprintf("timestamp %s outside accepted window", o.Time.UTC().Format(time.RFC3339))
	}
	unit, ok := reg.Channel(station, o.ChannelID)
	if !ok {
		return "unknown channel " + o.ChannelID
	}
	if o.Unit != unit {
		return fmt.Sprintf("unit mismatch: channel %s expects %q, got %q", o.ChannelID, unit, o.Unit)
	}
	return ""
}
