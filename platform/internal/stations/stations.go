// Package stations knows which stations exist and which telemetry channels each has. The registry service is the
// only source: Watch reads its network document and refreshes the list, so a station added in the console can
// connect within one interval.
package stations

import (
	"sync"

	"github.com/openkaldera/kaldera/contracts/go/wire"
)

// Station is one registered station.
type Station struct {
	ID       string         `json:"station_id"`
	Channels []wire.Channel `json:"channels"`
}

// Registry is the set of stations last read from the registry service. Safe for concurrent use: the set is
// replaced while requests read it.
type Registry struct {
	mu   sync.RWMutex
	byID map[string]Station
	doc  *wire.NetworkDocument
}

// Network returns the registry's network document as last read, or nil before the first read. Callers must not
// modify it.
func (r *Registry) Network() *wire.NetworkDocument {
	r.mu.RLock()
	defer r.mu.RUnlock()
	return r.doc
}

// SetNetwork replaces the stations with those of a network document, and keeps the document.
func (r *Registry) SetNetwork(d *wire.NetworkDocument) {
	r.Set(FromRegistry(d))
	r.mu.Lock()
	r.doc = d
	r.mu.Unlock()
}

// New returns a Registry with the given stations; Set replaces them.
func New(list ...Station) *Registry {
	r := &Registry{}
	r.Set(list)
	return r
}

// Get returns a station by ID.
func (r *Registry) Get(id string) (Station, bool) {
	r.mu.RLock()
	defer r.mu.RUnlock()
	s, ok := r.byID[id]
	return s, ok
}

// Channel returns the unit of a channel registered for a station.
func (r *Registry) Channel(station, channel string) (unit string, ok bool) {
	s, ok := r.Get(station)
	if !ok {
		return "", false
	}
	for _, c := range s.Channels {
		if c.ID == channel {
			return c.Unit, true
		}
	}
	return "", false
}

// All returns every station, in no particular order.
func (r *Registry) All() []Station {
	r.mu.RLock()
	defer r.mu.RUnlock()
	out := make([]Station, 0, len(r.byID))
	for _, s := range r.byID {
		out = append(out, s)
	}
	return out
}

// Set replaces the stations.
func (r *Registry) Set(list []Station) {
	m := make(map[string]Station, len(list))
	for _, s := range list {
		m[s.ID] = s
	}
	r.mu.Lock()
	r.byID = m
	r.mu.Unlock()
}
