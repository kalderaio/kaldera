// Package waveform validates miniSEED 3 records arriving from gateways and keeps per-stream watermarks.
//
// An upload body is concatenated miniSEED 3 records. If the body cannot be split into records (a header or CRC
// fails), the whole upload is refused, because the bytes were damaged in transit and a resend can fix that.
// A record that splits correctly but breaks a rule (unknown stream, wrong sample rate, implausible time,
// inconsistent Steim data) is dead-lettered with its reason, and the rest of the upload is accepted.
package waveform

import (
	"fmt"
	"math"
	"sort"
	"sync"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/inventory"
	"github.com/openkaldera/kaldera/shared/mseed3"
)

// Topic names. They match deploy/strimzi/base/topics.yaml and scripts/local/stack-up.sh.
const (
	Topic           = "waveform.mseed.v1"
	TopicDeadLetter = "waveform.deadletter.v1"
)

const (
	MaxUploadBytes   = 16 << 20
	maxFuture        = time.Hour
	maxSamplesRecord = 100000
	rateTolerance    = 1e-6
)

var earliest = time.Date(1990, 1, 1, 0, 0, 0, 0, time.UTC)

// Item is one accepted record.
type Item struct {
	SID     string
	Record  []byte
	Start   time.Time
	End     time.Time
	Samples int
}

// Rejected is one dead-lettered record.
type Rejected struct {
	SID    string
	Record []byte
	Reason string
}

// Result splits an upload into accepted and rejected records.
type Result struct {
	Valid   []Item
	Invalid []Rejected
}

// Validate checks every record of an upload against the stream registry.
func Validate(body []byte, ix *inventory.Index, now time.Time) (Result, error) {
	var res Result
	recs, err := mseed3.Split(body)
	if err != nil {
		return res, err
	}
	for _, b := range recs {
		r, _, err := mseed3.Decode(b)
		if err != nil {
			h, _ := mseed3.ParseHeader(b)
			res.Invalid = append(res.Invalid, Rejected{SID: h.SID, Record: b, Reason: "decode: " + err.Error()})
			continue
		}
		if reason := check(r, ix, now); reason != "" {
			res.Invalid = append(res.Invalid, Rejected{SID: r.SID, Record: b, Reason: reason})
			continue
		}
		n := len(r.Samples)
		if r.Encoding == mseed3.EncodingText {
			n = 0
		}
		res.Valid = append(res.Valid, Item{SID: r.SID, Record: b, Start: r.Start, End: r.End(), Samples: n})
	}
	return res, nil
}

func check(r *mseed3.Record, ix *inventory.Index, now time.Time) string {
	if r.Start.Before(earliest) || r.Start.After(now.Add(maxFuture)) {
		return fmt.Sprintf("start time %s is implausible", r.Start.Format(time.RFC3339))
	}
	st, err := ix.Find(r.SID, r.Start)
	if err != nil {
		return err.Error()
	}
	switch st.Kind {
	case inventory.KindLog:
		if r.Encoding != mseed3.EncodingText {
			return "log stream record is not text"
		}
	case inventory.KindWaveform, inventory.KindScalar:
		if r.Encoding == mseed3.EncodingText {
			return st.Kind + " stream record is text"
		}
		if len(r.Samples) == 0 || len(r.Samples) > maxSamplesRecord {
			return fmt.Sprintf("%d samples in one record", len(r.Samples))
		}
		if math.Abs(r.SampleRate-st.SampleRate) > rateTolerance*st.SampleRate {
			return fmt.Sprintf("sample rate %g Hz, registry says %g Hz", r.SampleRate, st.SampleRate)
		}
	default:
		return "stream kind " + st.Kind + " is not accepted on this endpoint"
	}
	return ""
}

// Watermark is per-stream accounting for one hop.
type Watermark struct {
	SID         string    `json:"sid"`
	Records     int64     `json:"records"`
	Samples     int64     `json:"samples"`
	LastEnd     time.Time `json:"last_end"`
	LastArrival time.Time `json:"last_arrival"`
	LatencySec  float64   `json:"latency_seconds"`
	Rejected    int64     `json:"rejected"`
}

// Watermarks is a concurrency-safe set of watermarks.
type Watermarks struct {
	mu sync.Mutex
	m  map[string]*Watermark
}

func NewWatermarks() *Watermarks { return &Watermarks{m: map[string]*Watermark{}} }

func (w *Watermarks) get(sid string) *Watermark {
	x := w.m[sid]
	if x == nil {
		x = &Watermark{SID: sid}
		w.m[sid] = x
	}
	return x
}

func (w *Watermarks) Observe(sid string, end time.Time, samples int, now time.Time) {
	w.mu.Lock()
	defer w.mu.Unlock()
	x := w.get(sid)
	x.Records++
	x.Samples += int64(samples)
	if end.After(x.LastEnd) {
		x.LastEnd, x.LastArrival, x.LatencySec = end, now, now.Sub(end).Seconds()
	}
}

func (w *Watermarks) Reject(sid string) {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.get(sid).Rejected++
}

// Snapshot returns the watermarks sorted by SID.
func (w *Watermarks) Snapshot() []Watermark {
	w.mu.Lock()
	defer w.mu.Unlock()
	out := make([]Watermark, 0, len(w.m))
	for _, x := range w.m {
		out = append(out, *x)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].SID < out[j].SID })
	return out
}
