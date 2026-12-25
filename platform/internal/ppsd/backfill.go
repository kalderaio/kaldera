package ppsd

import (
	"sort"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/inventory"
	"github.com/openkaldera/kaldera/shared/mseed3"
)

// Backfillable lists, sorted, the waveform streams with an epoch overlapping [from, to) whose response lets their
// PSD be computed.
func Backfillable(inv *inventory.Inventory, from, to time.Time) []string {
	if inv == nil {
		return nil
	}
	seen := map[string]bool{}
	for _, n := range inv.Networks {
		for _, s := range n.Stations {
			for _, st := range s.Streams {
				if st.Kind != inventory.KindWaveform || seen[st.SID] {
					continue
				}
				if (st.Start != nil && !st.Start.Before(to)) || (st.End != nil && !st.End.After(from)) {
					continue
				}
				if c, _ := correctorFor(st); c != nil {
					seen[st.SID] = true
				}
			}
		}
	}
	out := make([]string, 0, len(seen))
	for sid := range seen {
		out = append(out, sid)
	}
	sort.Strings(out)
	return out
}

// Compute returns the segments that start in [from, to), computed from archived records the way the live tracker
// does; the records should cover [from, to+Half).
func Compute(inv *inventory.Inventory, cfg Config, recs []*mseed3.Record, from, to time.Time) []Segment {
	tr := NewTracker(cfg)
	tr.SetInventory(inv)
	sorted := append([]*mseed3.Record{}, recs...)
	sort.SliceStable(sorted, func(i, j int) bool { return sorted[i].Start.Before(sorted[j].Start) })
	for _, r := range sorted {
		tr.Add(r)
	}
	tr.Tick(to.Add(SegmentLength + tr.Late + time.Minute))
	var out []Segment
	for _, s := range tr.Take() {
		if !s.Start.Before(from) && s.Start.Before(to) {
			out = append(out, s)
		}
	}
	return out
}
