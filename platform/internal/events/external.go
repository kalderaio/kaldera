package events

// External catalogues: events imported from another agency's catalogue, kept apart from the observatory's own, and
// matched against another catalogue by origin time, epicentral distance and magnitude.

import (
	"math"
	"net/url"
	"sort"
	"time"
)

// Source names where an imported event came from.
type Source struct {
	Agency      string    `json:"agency"`
	PublicID    string    `json:"public_id"` // the event's QuakeML resource identifier at the source
	Author      string    `json:"author"`
	QuakeMLType string    `json:"quakeml_type"`
	URI         string    `json:"uri"` // the query URL or file name it was read from
	ImportedAt  time.Time `json:"imported_at"`
	ImportedBy  string    `json:"imported_by"`
}

// ExternalSource is the agency an external catalogue mirrors, and its FDSN event service, if it has one.
type ExternalSource struct {
	Agency      string `json:"agency"`
	FDSNWS      string `json:"fdsnws"` // base URL, e.g. https://agency.example.org (the service is at /fdsnws/event/1/)
	Description string `json:"description"`
}

// MatchTolerance says how far apart two events may be and still be taken to be the same.
type MatchTolerance struct {
	TimeS      float64 `json:"time_s"`
	DistanceKm float64 `json:"distance_km"`
	Magnitude  float64 `json:"magnitude"`
}

var defaultTolerance = MatchTolerance{TimeS: 10, DistanceKm: 30, Magnitude: 1}

func (m *MatchTolerance) check() error {
	if !(m.TimeS > 0 && m.TimeS <= 300) || !(m.DistanceKm > 0 && m.DistanceKm <= 1000) || !(m.Magnitude > 0 && m.Magnitude <= 5) {
		return invalid("match: time_s above 0 to 300, distance_km above 0 to 1000, magnitude above 0 to 5")
	}
	return nil
}

// tolerance is the catalogue's own, else the default.
func (c Catalogue) tolerance() MatchTolerance {
	if c.Settings.Match != nil {
		return *c.Settings.Match
	}
	return defaultTolerance
}

func (s *CatalogueSettings) checkExternal(external bool) error {
	if !external {
		if s.Source != nil || s.Match != nil {
			return invalid("settings.source and settings.match are for external catalogues")
		}
		return nil
	}
	if len(s.Automatic) > 0 {
		return invalid("no automatic task runs in an external catalogue")
	}
	if s.Source == nil || s.Source.Agency == "" || len(s.Source.Agency) > 64 || len(s.Source.Description) > 1000 {
		return invalid("an external catalogue names its source: settings.source.agency, up to 64 characters")
	}
	if s.Source.FDSNWS != "" {
		u, err := url.Parse(s.Source.FDSNWS)
		if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Host == "" || u.User != nil || u.RawQuery != "" {
			return invalid("settings.source.fdsnws must be an http(s) base URL without credentials or query")
		}
	}
	if s.Match != nil {
		return s.Match.check()
	}
	return nil
}

// point is an event as matching needs it.
type point struct {
	id       string
	at       time.Time
	lat, lon *float64
	mag      *float64
}

func pointOf(e Event) point {
	p := point{id: e.ID, at: e.Time, mag: e.Magnitude}
	if o := e.Origin; o != nil {
		lat, lon := o.Latitude, o.Longitude
		p.at, p.lat, p.lon = o.Time, &lat, &lon
	}
	return p
}

// MatchPair is an incoming (left) event taken to be the same as a local (right) one.
type MatchPair struct {
	Left       string   `json:"left"`
	Right      string   `json:"right"`
	DtS        float64  `json:"dt_s"`        // left's origin time (or predicted arrival at the summit) minus right's time
	DistanceKm *float64 `json:"distance_km"` // null when either has no origin
	DMag       *float64 `json:"dmag"`        // left minus right; null when either has no magnitude
}

func distanceKm(lat1, lon1, lat2, lon2 float64) float64 {
	const r = 6371.0
	p1, p2 := lat1*math.Pi/180, lat2*math.Pi/180
	dp, dl := p2-p1, (lon2-lon1)*math.Pi/180
	h := math.Sin(dp/2)*math.Sin(dp/2) + math.Cos(p1)*math.Cos(p2)*math.Sin(dl/2)*math.Sin(dl/2)
	return 2 * r * math.Asin(math.Min(1, math.Sqrt(h)))
}

// travelS is how long a P wave from p takes to reach the summit: a local event without an origin is timed by its
// first arrival there, not by its origin time.
type travelS func(p point) float64

const apparentVpKmS = 6.0

func summitTravel(v Volcano) travelS {
	if v.Location == nil || (v.Location.Summit.Lat == 0 && v.Location.Summit.Lon == 0) {
		return func(point) float64 { return 0 }
	}
	s := v.Location.Summit
	return func(p point) float64 {
		if p.lat == nil {
			return 0
		}
		return distanceKm(*p.lat, *p.lon, s.Lat, s.Lon) / apparentVpKmS
	}
}

// matchPoints pairs left with right events within tol, best pairs first, each event at most once. The score adds
// each difference as a fraction of its tolerance. A right event without an origin is compared by its time with
// the left one's predicted arrival at the summit.
func matchPoints(left, right []point, tol MatchTolerance, travel travelS) []MatchPair {
	sort.SliceStable(right, func(i, j int) bool { return right[i].at.Before(right[j].at) })
	type cand struct {
		i, j  int
		score float64
		pair  MatchPair
	}
	var cands []cand
	window := time.Duration((tol.TimeS + 300) * float64(time.Second))
	for i, l := range left {
		lo := sort.Search(len(right), func(k int) bool { return !right[k].at.Before(l.at.Add(-window)) })
		for j := lo; j < len(right) && !right[j].at.After(l.at.Add(window)); j++ {
			r := right[j]
			pair := MatchPair{Left: l.id, Right: r.id}
			expected := l.at
			if r.lat == nil {
				expected = l.at.Add(time.Duration(travel(l) * float64(time.Second)))
			}
			pair.DtS = math.Round(expected.Sub(r.at).Seconds()*1000) / 1000
			dt := math.Abs(expected.Sub(r.at).Seconds())
			if dt > tol.TimeS {
				continue
			}
			score := dt / tol.TimeS
			if l.lat != nil && r.lat != nil {
				d := distanceKm(*l.lat, *l.lon, *r.lat, *r.lon)
				if d > tol.DistanceKm {
					continue
				}
				d = math.Round(d*100) / 100
				pair.DistanceKm = &d
				score += d / tol.DistanceKm
			}
			if l.mag != nil && r.mag != nil {
				dm := math.Round((*l.mag-*r.mag)*100) / 100
				if math.Abs(dm) > tol.Magnitude {
					continue
				}
				pair.DMag = &dm
				score += math.Abs(dm) / tol.Magnitude
			}
			cands = append(cands, cand{i, j, score, pair})
		}
	}
	sort.SliceStable(cands, func(a, b int) bool { return cands[a].score < cands[b].score })
	usedL, usedR := map[int]bool{}, map[int]bool{}
	var chosen []cand
	for _, c := range cands {
		if usedL[c.i] || usedR[c.j] {
			continue
		}
		usedL[c.i], usedR[c.j] = true, true
		chosen = append(chosen, c)
	}
	sort.Slice(chosen, func(a, b int) bool { return chosen[a].i < chosen[b].i })
	out := make([]MatchPair, len(chosen))
	for k, c := range chosen {
		out[k] = c.pair
	}
	return out
}
