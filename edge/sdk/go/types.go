// Package sdk lets programs on a station hand data to the local kaldera agent, which keeps it through power and link
// loss and uploads it. It uses only the standard library.
package sdk

import (
	"fmt"
	"time"
)

// Observation is one reading of a channel the station is registered for. Seq is optional: the agent numbers
// readings itself when it is zero.
type Observation struct {
	Channel string    `json:"channel"`
	Time    time.Time `json:"time"`
	Value   float64   `json:"value"`
	Quality uint32    `json:"quality,omitempty"`
	Seq     uint64    `json:"seq,omitempty"`
}

type Channel struct {
	ID   string `json:"id"`
	Unit string `json:"unit"`
}

// Station is what the agent runs: its identity and the channels it accepts readings for (empty accepts any).
type Station struct {
	StationID    string    `json:"station_id"`
	AgentVersion string    `json:"agent_version"`
	Channels     []Channel `json:"channels"`
}

// Segment describes one file of a segment stream (an image, a spectrum, a raw instrument file).
type Segment struct {
	SID         string
	Start, End  time.Time
	ContentType string
}

// Health is a component's own report, sent with the station's heartbeat.
type Health struct {
	Component string `json:"component"`
	OK        bool   `json:"ok"`
	Detail    string `json:"detail,omitempty"`
}

type ObserveRequest struct {
	Observations []Observation `json:"observations"`
}

type ObserveResponse struct {
	Accepted int `json:"accepted"`
}

// Error is the agent's refusal. Retryable is false when sending the same request again cannot succeed.
type Error struct {
	Status    int    `json:"-"`
	Message   string `json:"error"`
	Retryable bool   `json:"retryable"`
}

func (e *Error) Error() string { return fmt.Sprintf("agent: %d: %s", e.Status, e.Message) }
