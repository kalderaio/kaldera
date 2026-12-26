package lahar

import (
	"context"
	"log/slog"
	"math"
	"slices"
	"sort"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/api"
)

// detectWindow is how far back each pass looks for a run above the detection threshold.
const detectWindow = 60 * time.Minute

// run is a stretch of minutes at a detector: above detection for at least the minimum duration.
type flowRun struct {
	onset, peakAt time.Time
	peak          float64
	duration      time.Duration
}

// findRun is the latest run in a per-minute series that is above detection for minDur, with its peak and how long
// it stayed above watch.
func findRun(v series, from time.Time, th FlowThreshold) *flowRun {
	need := max(1, int(math.Ceil(th.MinDuration/60)))
	var found *flowRun
	for i := 0; i < len(v); {
		if isMissing(v[i]) || v[i] < th.Detection {
			i++
			continue
		}
		j := i
		for j < len(v) && !isMissing(v[j]) && v[j] >= th.Detection {
			j++
		}
		if j-i >= need {
			r := &flowRun{onset: from.Add(time.Duration(i) * time.Minute)}
			k := i
			for k < len(v) && !isMissing(v[k]) && v[k] >= th.Watch {
				if v[k] > r.peak {
					r.peak, r.peakAt = v[k], from.Add(time.Duration(k)*time.Minute)
				}
				k++
			}
			r.duration = time.Duration(k-i) * time.Minute
			found = r
		}
		i = j
	}
	return found
}

// DetectOnce looks at every active flow detector for a run above its river's detection threshold. A run on a
// river with no detection in the last flowHold opens a pending detection; a run at another detector while one is
// open adds that detector's sighting (which gives the front speed); a sighting already recorded keeps its largest
// peak. Writes are serialised, so replicas running it at once do not open the same detection twice.
func (s *Service) DetectOnce(ctx context.Context) (opened int, err error) {
	now := s.now()
	err = s.Store.Write(ctx, func(t tx) error {
		snap := newSnapshot(t, now)
		from := gridStart(now.Add(-detectWindow), time.Minute)
		for _, d := range snap.detectors {
			if !d.Active || d.Kind == "water_level" {
				continue
			}
			r := snap.river(d.RiverID)
			if r == nil {
				continue
			}
			found := findRun(ampSeries(t, "detector:"+d.ID, from, now, time.Minute), from, r.Thresholds.Flow)
			if found == nil {
				continue
			}
			if s.record(t, snap, r, &d, found, now) {
				opened++
			}
		}
		return nil
	})
	return opened, err
}

func (s *Service) record(t tx, snap *snapshot, r *River, d *Detector, found *flowRun, now time.Time) bool {
	sight := Sighting{DetectorID: d.ID, Onset: found.onset, PeakAt: found.peakAt, Peak: found.peak, DurationS: found.duration.Seconds()}
	for i := range snap.events {
		e := &snap.events[i]
		if e.RiverID != r.ID || found.onset.Before(e.DetectedAt.Add(-detectWindow)) || found.onset.After(e.DetectedAt.Add(flowHold)) {
			continue
		}
		at := slices.IndexFunc(e.Stations, func(x Sighting) bool { return x.DetectorID == d.ID })
		switch {
		case at >= 0 && found.peak <= e.Stations[at].Peak:
			return false
		case at >= 0:
			e.Stations[at].Peak, e.Stations[at].PeakAt = found.peak, found.peakAt
			e.Stations[at].DurationS = math.Max(e.Stations[at].DurationS, sight.DurationS)
		case e.Status == "rejected":
			return false
		default:
			e.Stations = append(e.Stations, sight)
			km := map[string]float64{}
			for _, x := range snap.detectors {
				km[x.ID] = x.DistanceKm
			}
			sort.SliceStable(e.Stations, func(a, b int) bool { return km[e.Stations[a].DetectorID] < km[e.Stations[b].DetectorID] })
		}
		t.Put(kFlowEvents, e.ID, e)
		return false
	}
	e := FlowEvent{ID: api.NewID("fe"), RiverID: r.ID, DetectedAt: now, Status: "pending", Stations: []Sighting{sight}, Arrivals: []Arrival{}}
	e.Name = nameOf("flow_event", e.ID)
	t.Put(kFlowEvents, e.ID, &e)
	snap.events = append([]FlowEvent{e}, snap.events...)
	slog.Warn("lahar: flow detected", "audit", true, "name", e.Name, "river", r.ID, "detector", d.ID, "peak", found.peak, "by", "system")
	return true
}

// RunJobs runs detection every interval until ctx ends.
func (s *Service) RunJobs(ctx context.Context, every time.Duration, pull *Puller) {
	tick := time.NewTicker(every)
	defer tick.Stop()
	for {
		if pull != nil {
			pull.Once(ctx, s)
		}
		if _, err := s.DetectOnce(ctx); err != nil && ctx.Err() == nil {
			slog.Error("lahar: detection pass failed", "err", err)
		}
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}
	}
}
