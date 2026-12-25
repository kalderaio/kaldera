package health

import (
	"fmt"
	"sort"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/kafkastats"
)

const defaultLagAfter = 15 * time.Minute

// LagRules decide when a consumer group that falls behind becomes an incident. A group may be behind by at most its
// limit, measured as time at the topic's write rate, and never by more than half the topic's retention, so the
// alert comes well before Kafka deletes what the group has not read.
type LagRules struct {
	After  string            `json:"after"`  // the default limit; 15m when empty
	Groups map[string]string `json:"groups"` // per group: a duration, or "off" to ignore the group
}

func (r LagRules) limit(group string) (time.Duration, bool) {
	s := r.Groups[group]
	if s == "off" {
		return 0, false
	}
	if s == "" {
		s = r.After
	}
	if d, err := time.ParseDuration(s); err == nil && d > 0 {
		return d, true
	}
	return defaultLagAfter, true
}

// Validate refuses limits that are not durations, so a typo in the configuration fails at start.
func (r LagRules) Validate() error {
	check := func(name, s string) error {
		if s == "" || s == "off" && name != "after" {
			return nil
		}
		if d, err := time.ParseDuration(s); err != nil || d <= 0 {
			return fmt.Errorf("kafka_lag %s: %q is not a positive duration", name, s)
		}
		return nil
	}
	if err := check("after", r.After); err != nil {
		return err
	}
	for g, s := range r.Groups {
		if err := check("groups."+g, s); err != nil {
			return err
		}
	}
	return nil
}

// LagIncidents turns the Kafka view into one incident per consumer group that is too far behind or has lost
// messages to retention. A view without a good sample yields none: Kafka being unreachable is shown on its own.
func LagIncidents(v kafkastats.View, rules LagRules) []Incident {
	if !v.Configured || v.At == nil {
		return nil
	}
	retention := map[string]time.Duration{}
	for _, t := range v.Topics {
		if t.RetentionMs > 0 {
			retention[t.Name] = time.Duration(t.RetentionMs) * time.Millisecond
		}
	}
	var out []Incident
	for _, g := range v.Groups {
		limit, on := rules.limit(g.ID)
		if !on {
			continue
		}
		var reason string
		var evidence []string
		for _, t := range g.Topics {
			max := limit
			if r := retention[t.Topic]; r > 0 && r/2 < max {
				max = r / 2
			}
			switch {
			case t.Expired > 0:
				reason = "messages were deleted by retention before the group read them"
				evidence = append(evidence, fmt.Sprintf("%s: %d message(s) expired unread; %d behind", t.Topic, t.Expired, t.Lag))
			case t.LagSeconds != nil && time.Duration(*t.LagSeconds*float64(time.Second)) > max:
				behind := time.Duration(*t.LagSeconds * float64(time.Second)).Round(time.Second)
				if reason == "" {
					reason = "the group is falling behind"
				}
				ev := fmt.Sprintf("%s: %d message(s) behind, about %s at the write rate; limit %s", t.Topic, t.Lag, behind, max)
				if r := retention[t.Topic]; r > 0 {
					ev += fmt.Sprintf("; kept %s", r)
				}
				evidence = append(evidence, ev)
			}
		}
		if reason == "" {
			continue
		}
		if g.Members == 0 {
			evidence = append(evidence, "no consumer is running in the group")
		}
		out = append(out, Incident{Root: Resource{ID: g.ID, Kind: "consumer-group", Layer: LayerStreams}, Reason: reason,
			Evidence: evidence, Impacted: []Resource{}})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Root.ID < out[j].Root.ID })
	return out
}

// With adds incidents found outside Evaluate, keeping the report's order and counts.
func (r Report) With(extra []Incident) Report {
	if len(extra) == 0 {
		return r
	}
	r.Incidents = append(append([]Incident{}, r.Incidents...), extra...)
	by := map[string]int{}
	for k, n := range r.ByLayer {
		by[k] = n
	}
	for _, in := range extra {
		by[in.Root.Layer]++
	}
	r.ByLayer = by
	sort.SliceStable(r.Incidents, func(i, j int) bool {
		return layerOrder[r.Incidents[i].Root.Layer] < layerOrder[r.Incidents[j].Root.Layer]
	})
	r.Healthy = false
	return r
}
