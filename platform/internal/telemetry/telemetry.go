// Package telemetry holds the stream contract shared by ingest and the projector:
// topic names, the dead-letter record, and the row layout for the observations table.
package telemetry

import (
	"encoding/json"
	"math"
	"strconv"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/wire"
)

// Topic names. Match deploy/strimzi/base/topics.yaml.
const (
	TopicTelemetry = "telemetry.v1"
	TopicDLQ       = "ingest.dlq.v1"
)

// DeadLetter is written to the DLQ topic when an item fails validation. Nothing is dropped silently.
type DeadLetter struct {
	Reason      string           `json:"reason"`
	ReceivedAt  time.Time        `json:"received_at"`
	Observation wire.Observation `json:"observation"`
}

// Row is one row of the observations table, as ClickHouse JSONEachRow expects it.
type Row struct {
	StationID string  `json:"station_id"`
	ChannelID string  `json:"channel_id"`
	Seq       uint64  `json:"seq"`
	TS        string  `json:"ts"` // "2006-01-02 15:04:05.000000" in UTC
	Value     float64 `json:"value"`
	Unit      string  `json:"unit"`
	Quality   uint32  `json:"quality"`
}

// TSLayout is the DateTime64(6) text format used for ts.
const TSLayout = "2006-01-02 15:04:05.000000"

func RowFor(o wire.Observation) Row {
	return Row{
		StationID: o.StationID,
		ChannelID: o.ChannelID,
		Seq:       o.Seq,
		TS:        o.Time.UTC().Format(TSLayout),
		Value:     o.Value,
		Unit:      o.Unit,
		Quality:   o.Quality,
	}
}

// MarshalRow encodes a row for JSONEachRow.
func MarshalRow(o wire.Observation) ([]byte, error) {
	return json.Marshal(RowFor(o))
}

// MarshalDeadLetter encodes a dead letter. JSON cannot carry NaN or Inf, so a non-finite value is
// replaced by 0 and its text is kept in value_text. The dead letter is never dropped for encoding.
func MarshalDeadLetter(d DeadLetter) ([]byte, error) {
	type wireDead struct {
		Reason      string           `json:"reason"`
		ReceivedAt  time.Time        `json:"received_at"`
		ValueText   string           `json:"value_text,omitempty"`
		Observation wire.Observation `json:"observation"`
	}
	out := wireDead{Reason: d.Reason, ReceivedAt: d.ReceivedAt, Observation: d.Observation}
	if math.IsNaN(d.Observation.Value) || math.IsInf(d.Observation.Value, 0) {
		out.ValueText = strconv.FormatFloat(d.Observation.Value, 'g', -1, 64)
		out.Observation.Value = 0
	}
	return json.Marshal(out)
}
