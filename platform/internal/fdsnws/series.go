package fdsnws

import (
	"encoding/json"
	"math"
	"net/http"
	"sort"
	"strconv"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/dataaccess"
	"github.com/openkaldera/kaldera/platform/internal/inventory"
	"github.com/openkaldera/kaldera/shared/mseed3"
)

// JSON endpoints for the console and other web clients, which cannot decode miniSEED. Analysis code should use
// dataselect: these return plotting data, decimated to at most max_points buckets.

// StreamInfo is one entry of GET /v1/streams.
type StreamInfo struct {
	SID        string  `json:"sid"`
	Network    string  `json:"network"`
	Station    string  `json:"station"`
	Location   string  `json:"location"`
	Channel    string  `json:"channel"`
	Kind       string  `json:"kind"`
	SampleRate float64 `json:"sample_rate"`
	Sensor     string  `json:"sensor"`
	// Overall sensitivity, counts per GainUnit (for example M/S), so charts can show physical units.
	Gain     float64 `json:"gain,omitempty"`
	GainUnit string  `json:"gain_unit,omitempty"`
}

// Point is one plotted bucket. Without decimation, Min and Max are the same sample.
type Point struct {
	T   time.Time `json:"t"`
	Min float64   `json:"min"`
	Max float64   `json:"max"`
}

// Gap is a stretch with no data inside the requested window.
type Gap struct {
	Start time.Time `json:"start"`
	End   time.Time `json:"end"`
}

// Series is the body of GET /v1/series.
type Series struct {
	SID        string    `json:"sid"`
	Kind       string    `json:"kind"`
	SampleRate float64   `json:"sample_rate"`
	Start      time.Time `json:"start"`
	End        time.Time `json:"end"`
	Decimated  bool      `json:"decimated"`
	Points     []Point   `json:"points"`
	Gaps       []Gap     `json:"gaps"`
}

const (
	defaultMaxPoints = 2000
	maxMaxPoints     = 20000
	maxSeriesSamples = 50_000_000
)

func (s *Service) mountJSON(mux *http.ServeMux) {
	mux.HandleFunc("GET /v1/streams", s.streams)
	mux.HandleFunc("GET /v1/series", s.series)
	mux.HandleFunc("GET /v1/export", s.export)
	mux.HandleFunc("GET /v1/inventory", s.inventoryJSON)
	mux.HandleFunc("GET /v1/waveform", s.waveform)
	mux.HandleFunc("GET /v1/envelope", s.envelopeHandler)
	mux.HandleFunc("GET /v1/response", s.response)
}

// inventoryJSON serves this region's own stream registry (stations it owns, that the token may read), for another
// region's "federate inventory" to merge. Stations owned elsewhere are left out, so inventories never echo
// between regions.
func (s *Service) inventoryJSON(w http.ResponseWriter, r *http.Request) {
	tok, readable, ok := s.Access.Require(w, r, s.Auth, "fdsnws.stations.read")
	if !ok {
		return
	}
	src := s.inv()
	restricted := false
	for _, n := range src.Networks {
		for _, st := range n.Stations {
			restricted = restricted || st.Restricted && readable.Has(st.Code)
		}
	}
	precise, ok := s.precise(w, r, tok, restricted)
	if !ok {
		return
	}
	out := *src
	out.Networks = nil
	for _, n := range src.Networks {
		nn := n
		nn.Stations = nil
		for _, st := range n.Stations {
			if (st.HomeRegion == "" || st.HomeRegion == s.Region) && readable.Has(st.Code) {
				nn.Stations = append(nn.Stations, precise(st))
			}
		}
		if len(nn.Stations) > 0 {
			out.Networks = append(out.Networks, nn)
		}
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(out)
}

func (s *Service) streams(w http.ResponseWriter, r *http.Request) {
	_, readable, ok := s.Access.Require(w, r, s.Auth, "fdsnws.streams.read")
	if !ok {
		return
	}
	out := []StreamInfo{}
	seen := map[string]bool{}
	for _, n := range s.inv().Networks {
		for _, st := range n.Stations {
			for _, x := range st.Streams {
				if seen[x.SID] || !readable.Has(dataaccess.StreamID(x.SID)) {
					continue
				}
				seen[x.SID] = true
				out = append(out, StreamInfo{SID: x.SID, Network: n.Code, Station: st.Code, Location: x.Location,
					Channel: x.Channel, Kind: x.Kind, SampleRate: x.SampleRate, Sensor: x.Sensor, Gain: x.Gain, GainUnit: x.GainUnit})
			}
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].SID < out[j].SID })
	writeJSON(w, http.StatusOK, map[string]any{"streams": out})
}

func (s *Service) series(w http.ResponseWriter, r *http.Request) {
	_, readable, ok := s.Access.Require(w, r, s.Auth, "fdsnws.streams.read")
	if !ok {
		return
	}
	q := r.URL.Query()
	sid := q.Get("sid")
	if _, err := mseed3.ParseSID(sid); err != nil {
		jsonError(w, http.StatusBadRequest, err.Error())
		return
	}
	start, err1 := time.Parse(time.RFC3339Nano, q.Get("start"))
	end, err2 := time.Parse(time.RFC3339Nano, q.Get("end"))
	if err1 != nil || err2 != nil || !start.Before(end) {
		jsonError(w, http.StatusBadRequest, "start and end must be RFC 3339 times with start before end")
		return
	}
	if end.Sub(start) > MaxWindow {
		jsonError(w, http.StatusRequestEntityTooLarge, "the window may span at most "+MaxWindow.String())
		return
	}
	maxPoints := defaultMaxPoints
	if v := q.Get("max_points"); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n < 10 || n > maxMaxPoints {
			jsonError(w, http.StatusBadRequest, "max_points must be between 10 and 20000")
			return
		}
		maxPoints = n
	}
	if !readable.Has(dataaccess.StreamID(sid)) {
		w.WriteHeader(http.StatusNoContent) // not visible to this caller, as if it did not exist
		return
	}
	idx := inventory.NewIndex(s.inv())
	epoch, err := idx.Find(sid, start)
	if err != nil {
		epoch, err = idx.Find(sid, end.Add(-time.Nanosecond))
	}
	if err != nil {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	kind := epoch.Kind
	if !inventory.Sampled(kind) {
		jsonError(w, http.StatusBadRequest, "series are available for waveform and scalar streams only")
		return
	}
	recs, err := s.Store.ReadRange(r.Context(), sid, start, end)
	if err != nil {
		jsonError(w, http.StatusInternalServerError, "archive read failed")
		return
	}
	total := 0
	for _, rec := range recs {
		total += len(rec.Samples)
	}
	if total == 0 {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	if total > maxSeriesSamples {
		jsonError(w, http.StatusRequestEntityTooLarge, "too many samples; ask for a shorter window")
		return
	}
	writeJSON(w, http.StatusOK, buildSeries(sid, kind, recs, start, end, maxPoints))
}

// buildSeries flattens records into points inside [start, end), decimating to maxPoints time buckets with the
// minimum and maximum of each, and reports gaps longer than 1.5 sample periods.
func buildSeries(sid, kind string, recs []*mseed3.Record, start, end time.Time, maxPoints int) Series {
	out := Series{SID: sid, Kind: kind, SampleRate: recs[0].SampleRate, Start: start, End: end, Points: []Point{}, Gaps: []Gap{}}
	type sample struct {
		t time.Time
		v float64
	}
	var all []sample
	for _, rec := range recs {
		for i, v := range rec.Samples {
			t := rec.Start.Add(mseed3.SampleOffset(i, rec.SampleRate))
			if t.Before(start) || !t.Before(end) {
				continue
			}
			all = append(all, sample{t, float64(v)})
		}
	}
	sort.SliceStable(all, func(i, j int) bool { return all[i].t.Before(all[j].t) })
	if len(all) == 0 {
		return out
	}
	period := time.Duration(float64(time.Second) / out.SampleRate)
	limit := period + period/2
	if all[0].t.Sub(start) > limit {
		out.Gaps = append(out.Gaps, Gap{start, all[0].t})
	}
	for i := 1; i < len(all); i++ {
		if all[i].t.Sub(all[i-1].t) > limit {
			out.Gaps = append(out.Gaps, Gap{all[i-1].t.Add(period), all[i].t})
		}
	}
	if last := all[len(all)-1].t.Add(period); end.Sub(last) > limit {
		out.Gaps = append(out.Gaps, Gap{last, end})
	}
	if len(all) <= maxPoints {
		for _, s := range all {
			out.Points = append(out.Points, Point{T: s.t, Min: s.v, Max: s.v})
		}
		return out
	}
	out.Decimated = true
	width := end.Sub(start) / time.Duration(maxPoints)
	if width <= 0 {
		width = time.Nanosecond
	}
	cur := -1
	for _, s := range all {
		b := int(s.t.Sub(start) / width)
		if b != cur {
			out.Points = append(out.Points, Point{T: start.Add(time.Duration(b) * width), Min: math.Inf(1), Max: math.Inf(-1)})
			cur = b
		}
		p := &out.Points[len(out.Points)-1]
		p.Min = math.Min(p.Min, s.v)
		p.Max = math.Max(p.Max, s.v)
	}
	return out
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	json.NewEncoder(w).Encode(v)
}

func jsonError(w http.ResponseWriter, code int, msg string) {
	writeJSON(w, code, map[string]string{"error": msg})
}
