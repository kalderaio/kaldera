package live

import (
	"sort"
	"sync"
	"time"
)

// Rate is a relay path's incoming bitrate, as last measured while it was pulling.
type Rate struct {
	Kbps float64   `json:"kbps"`
	At   time.Time `json:"at"`
}

type sample struct {
	bytes uint64
	at    time.Time
}

// Monitor samples the relay: the incoming bitrate of every path, and since when each warm feed has had no picture.
type Monitor struct {
	mu      sync.Mutex
	samples map[string]sample
	rates   map[string]Rate
	offline map[string]time.Time
}

// Observe takes one poll of the relay's paths; nil paths means the relay did not answer, so every warm feed is
// offline.
func (m *Monitor) Observe(now time.Time, paths map[string]PathState, feeds []Feed, warm map[string]bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.samples == nil {
		m.samples, m.rates, m.offline = map[string]sample{}, map[string]Rate{}, map[string]time.Time{}
	}
	for name, p := range paths {
		prev, seen := m.samples[name]
		m.samples[name] = sample{bytes: p.BytesReceived, at: now}
		dt := now.Sub(prev.at).Seconds()
		if !seen || !p.Ready || p.BytesReceived < prev.bytes || dt < 1 {
			continue
		}
		kbps := float64(p.BytesReceived-prev.bytes) * 8 / 1000 / dt
		if kbps <= 0 {
			continue
		}
		if r, ok := m.rates[name]; ok && now.Sub(r.At) < 2*time.Minute {
			kbps = 0.5*kbps + 0.5*r.Kbps
		}
		m.rates[name] = Rate{Kbps: kbps, At: now}
	}
	for name := range m.samples {
		if _, ok := paths[name]; !ok {
			delete(m.samples, name)
		}
	}
	keep := map[string]bool{}
	for _, f := range feeds {
		if !warm[f.ID] {
			continue
		}
		keep[f.ID] = true
		if paths != nil && paths[f.Path()].Ready {
			delete(m.offline, f.ID)
		} else if _, ok := m.offline[f.ID]; !ok {
			m.offline[f.ID] = now
		}
	}
	for id := range m.offline {
		if !keep[id] {
			delete(m.offline, id)
		}
	}
}

func (m *Monitor) Rate(path string) (Rate, bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	r, ok := m.rates[path]
	return r, ok
}

// OfflineSince is when a warm feed was last seen without a picture; false while it has one.
func (m *Monitor) OfflineSince(id string) (time.Time, bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	t, ok := m.offline[id]
	return t, ok
}

// warmSet is the feeds the relay keeps pulling: those marked warm, at most perSite per site, by id.
func warmSet(feeds []Feed, perSite int) map[string]bool {
	sorted := append([]Feed(nil), feeds...)
	sort.Slice(sorted, func(i, j int) bool { return sorted[i].ID < sorted[j].ID })
	count := map[string]int{}
	out := map[string]bool{}
	for _, f := range sorted {
		if f.Warm && count[f.SiteID] < perSite {
			count[f.SiteID]++
			out[f.ID] = true
		}
	}
	return out
}
