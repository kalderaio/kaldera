package qc

import (
	"math"
	"sort"
	"time"
)

// Criteria are the acceptance targets.
var Criteria = struct {
	Completeness float64 // fraction of samples archived within an hour
	P95, P99     float64 // seconds from a block's end to the platform
}{0.9995, 5, 15}

// StreamReport is one stream's acceptance figures over a period.
type StreamReport struct {
	SID                string   `json:"sid"`
	ExpectedSamples    int64    `json:"expected_samples"`
	RealtimeSamples    int64    `json:"realtime_samples"` // within QC's grace
	RealtimeShare      float64  `json:"realtime_share"`
	ArchivedWithinHour int64    `json:"archived_within_hour,omitempty"`
	Completeness       float64  `json:"completeness_within_hour,omitempty"`
	LatencyP95         float64  `json:"latency_p95_s"`
	LatencyP99         float64  `json:"latency_p99_s"`
	LatencyMax         float64  `json:"latency_max_s"`
	Gaps               int64    `json:"gaps"`
	FlatMinutes        int      `json:"flat_minutes"`
	Clipped            int64    `json:"clipped_samples"`
	Pass               bool     `json:"pass"`
	Failures           []string `json:"failures,omitempty"`
}

// Report is the acceptance report over a period.
type Report struct {
	From, To     time.Time      `json:"-"`
	Period       [2]string      `json:"period"`
	Pass         bool           `json:"pass"`
	Completeness string         `json:"completeness_source"`
	Streams      []StreamReport `json:"streams"`
}

// BuildReport combines QC totals, the archive's on-time samples (nil when the archive keeps no index) and the
// samples each stream should have produced in the period (from the inventory).
func BuildReport(from, to time.Time, totals []Totals, archived map[string]int64, expected map[string]int64) Report {
	rep := Report{From: from, To: to, Period: [2]string{from.UTC().Format(time.RFC3339), to.UTC().Format(time.RFC3339)}, Pass: true}
	rep.Completeness = "object-store index (stored within 1 hour of the last sample)"
	if archived == nil {
		rep.Completeness = "not measured: the archive keeps no index (ARCHIVE_BACKEND=sds); realtime share only"
	}
	byID := map[string]Totals{}
	for _, t := range totals {
		byID[t.SID] = t
	}
	sids := map[string]bool{}
	for sid := range expected {
		sids[sid] = true
	}
	for sid := range byID {
		sids[sid] = true
	}
	names := make([]string, 0, len(sids))
	for sid := range sids {
		names = append(names, sid)
	}
	sort.Strings(names)
	for _, sid := range names {
		t := byID[sid]
		exp := expected[sid]
		if exp == 0 {
			exp = t.Expected
		}
		sr := StreamReport{SID: sid, ExpectedSamples: exp, RealtimeSamples: t.Samples, Gaps: t.Gaps,
			FlatMinutes: t.FlatMinutes, Clipped: t.Clipped, LatencyMax: t.LatencyMax,
			LatencyP95: Quantile(t.LatencyHist, 0.95), LatencyP99: Quantile(t.LatencyHist, 0.99), Pass: true}
		if exp > 0 {
			sr.RealtimeShare = round6(float64(t.Samples) / float64(exp))
		}
		if archived != nil && exp > 0 {
			sr.ArchivedWithinHour = archived[sid]
			sr.Completeness = round6(math.Min(1, float64(archived[sid])/float64(exp)))
			if sr.Completeness < Criteria.Completeness {
				sr.Failures = append(sr.Failures, "completeness within 1 hour below 99.95%")
			}
		}
		if t.Minutes == 0 {
			sr.Failures = append(sr.Failures, "no data in the period")
		}
		if sr.LatencyP95 > Criteria.P95 {
			sr.Failures = append(sr.Failures, "latency p95 above 5 s")
		}
		if sr.LatencyP99 > Criteria.P99 {
			sr.Failures = append(sr.Failures, "latency p99 above 15 s")
		}
		if math.IsInf(sr.LatencyP95, 1) {
			sr.LatencyP95 = -1 // JSON has no infinity: -1 means beyond the last bucket
		}
		if math.IsInf(sr.LatencyP99, 1) {
			sr.LatencyP99 = -1
		}
		sr.Pass = len(sr.Failures) == 0
		rep.Pass = rep.Pass && sr.Pass
		rep.Streams = append(rep.Streams, sr)
	}
	return rep
}

func round6(v float64) float64 { return math.Round(v*1e6) / 1e6 }
