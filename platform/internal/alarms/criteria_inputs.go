package alarms

import (
	"context"
	"errors"
	"fmt"
	"math"
	"net/url"
	"slices"
	"strings"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/wire"
)

// InputKind is a product a condition can read.
type InputKind struct {
	Kind    string `json:"kind"`
	Unit    string `json:"unit"`
	Source  string `json:"source"`
	Station string `json:"station"` // required, optional or none
	// Count: the series holds events per bin of BinS seconds, so "count" sums them.
	Count bool `json:"count"`
	BinS  int  `json:"bin_s,omitempty"`
	// Waves: the wave types the input can read (dr: body or surface).
	Waves []string `json:"waves,omitempty"`
}

var inputKinds = []InputKind{
	{Kind: "event_rate", Unit: "events/h", Source: "events", Station: "none", Count: true, BinS: 3600},
	{Kind: "rsam", Unit: "counts", Source: "fdsnws", Station: "required"},
	{Kind: "dr", Unit: "cm²", Source: "fdsnws", Station: "required", Waves: drWaves},
	{Kind: "so2_flux", Unit: "t/d", Source: "gas", Station: "none"},
	{Kind: "tilt", Unit: "µrad", Source: "deformation", Station: "optional"},
	{Kind: "family_rate", Unit: "events/h", Source: "similarity", Station: "none", Count: true, BinS: 3600},
	{Kind: "dvv", Unit: "%", Source: "forecast", Station: "none"},
}

func inputKind(k string) (InputKind, bool) {
	for _, x := range inputKinds {
		if x.Kind == k {
			return x, true
		}
	}
	return InputKind{}, false
}

// Derived streams the conditions read from fdsnws, per station: RSAM, and body- or surface-wave reduced
// displacement (stored in 0.01 cm²; surface by default).
var derivedStreams = map[string][2]string{"rsam": {"RS", "UXZ"}, "dr": {"DR", "UXS"}, "dr/body": {"DR", "UXB"}}

var drWaves = []string{"surface", "body"}

var derivedScale = map[string]float64{"rsam": 1, "dr": 0.01}

var errNotConfigured = errors.New("source not configured")

// Inputs reads the products conditions are made of.
type Inputs interface {
	Fetch(ctx context.Context, volcano string, in Input, from, to time.Time) (Series, error)
	Options(ctx context.Context, volcano string) InputOptions
}

// InputOptions is what a rule builder can pick from for a volcano.
type InputOptions struct {
	Kinds      []InputKind       `json:"kinds"`
	Stations   []string          `json:"stations"`
	Tilt       []string          `json:"tilt_stations"`
	Pairs      []string          `json:"pairs"`
	EventTypes []string          `json:"event_types"`
	Families   []string          `json:"families"`
	Sources    map[string]string `json:"sources"`
}

// HTTPInputs reads the owning services' APIs as the alarm service's principal; an empty URL is a source not
// configured.
type HTTPInputs struct {
	Client                                                           *Client
	Events, FDSNWS, Registry, Gas, Deformation, Similarity, Forecast string
}

func (h *HTTPInputs) get(ctx context.Context, base, path string, q url.Values, out any) error {
	if base == "" {
		return errNotConfigured
	}
	u := trimURL(base) + path
	if len(q) > 0 {
		u += "?" + q.Encode()
	}
	return h.Client.get(ctx, u, out)
}

func rfc(t time.Time) string { return t.UTC().Format(time.RFC3339) }

// seriesSpan: fdsnws serves at most 31 days per series request.
const seriesSpan = 30 * 24 * time.Hour

func (h *HTTPInputs) Fetch(ctx context.Context, volcano string, in Input, from, to time.Time) (Series, error) {
	k, ok := inputKind(in.Kind)
	if !ok {
		return Series{}, fmt.Errorf("unknown input %s", in.Kind)
	}
	s := Series{Unit: k.Unit}
	switch in.Kind {
	case "event_rate":
		var r struct {
			Bins   []time.Time          `json:"bins"`
			Counts map[string][]float64 `json:"counts"`
			Total  struct {
				Counts []float64 `json:"counts"`
			} `json:"total"`
		}
		q := url.Values{"volcano": {volcano}, "start": {rfc(from)}, "end": {rfc(to)}, "bin": {"hour"}}
		if err := h.get(ctx, h.Events, "/v1/seismicity", q, &r); err != nil {
			return s, err
		}
		s.BinS = 3600
		for i, b := range r.Bins {
			v := 0.0
			if len(in.Types) == 0 {
				if i < len(r.Total.Counts) {
					v = r.Total.Counts[i]
				}
			} else {
				for _, typ := range in.Types {
					if c := r.Counts[typ]; i < len(c) {
						v += c[i]
					}
				}
			}
			s.T, s.V = append(s.T, b), append(s.V, v)
		}
	case "rsam", "dr":
		net, sta, ok := strings.Cut(in.Station, ".")
		if !ok {
			return s, fmt.Errorf("%s needs a NET.STA station", in.Kind)
		}
		ls := derivedStreams[in.Kind]
		if in.Kind == "dr" && in.Wave == "body" {
			ls = derivedStreams["dr/body"]
		}
		sid := "FDSN:" + strings.Join([]string{net, sta, ls[0], ls[1][:1], ls[1][1:2], ls[1][2:]}, "_")
		for f := from; f.Before(to); f = f.Add(seriesSpan) {
			t := f.Add(seriesSpan)
			if t.After(to) {
				t = to
			}
			var r struct {
				Points []struct {
					T   time.Time `json:"t"`
					V   *float64  `json:"v"`
					Min *float64  `json:"min"`
					Max *float64  `json:"max"`
				} `json:"points"`
			}
			pts := max(10, min(20000, int(t.Sub(f).Minutes()/10)))
			q := url.Values{"sid": {sid}, "start": {rfc(f)}, "end": {rfc(t)}, "max_points": {fmt.Sprint(pts)}}
			if err := h.get(ctx, h.FDSNWS, "/v1/series", q, &r); err != nil {
				return s, err
			}
			for _, p := range r.Points {
				switch {
				case p.V != nil:
					s.T, s.V = append(s.T, p.T), append(s.V, *p.V*derivedScale[in.Kind])
				case p.Min != nil && p.Max != nil:
					s.T, s.V = append(s.T, p.T), append(s.V, (*p.Min+*p.Max)/2*derivedScale[in.Kind])
				}
			}
		}
	case "so2_flux":
		days := int(math.Ceil(time.Since(from).Hours()/24)) + 1
		days = max(1, min(366, days))
		var r struct {
			Days []struct {
				Day      string   `json:"day"`
				Mean     *float64 `json:"mean_t_d"`
				Traverse *float64 `json:"traverse_t_d"`
			} `json:"days"`
		}
		if err := h.get(ctx, h.Gas, "/v1/flux/daily", url.Values{"volcano": {volcano}, "days": {fmt.Sprint(days)}}, &r); err != nil {
			return s, err
		}
		for _, d := range r.Days {
			day, err := time.Parse("2006-01-02", d.Day)
			if err != nil {
				continue
			}
			v := d.Mean
			if v == nil {
				v = d.Traverse
			}
			at := day.Add(12 * time.Hour)
			if v != nil && !at.Before(from) && !at.After(to) {
				s.T, s.V = append(s.T, at), append(s.V, *v)
			}
		}
	case "tilt":
		st := in.Station
		if st == "" {
			list, _ := h.tiltStations(ctx, volcano)
			if len(list) == 0 {
				return s, errors.New("no tiltmeter")
			}
			st = list[0]
		}
		var r struct {
			T      []time.Time `json:"t"`
			Radial []*float64  `json:"radial"`
		}
		q := url.Values{"volcano": {volcano}, "station": {st}, "from": {rfc(from)}, "to": {rfc(to)}}
		if err := h.get(ctx, h.Deformation, "/v1/tilt/series", q, &r); err != nil {
			return s, err
		}
		for i, t := range r.T {
			if i < len(r.Radial) && r.Radial[i] != nil {
				s.T, s.V = append(s.T, t), append(s.V, *r.Radial[i])
			}
		}
	case "family_rate":
		var r struct {
			Families []struct {
				ID      string `json:"id"`
				Members []struct {
					Time time.Time `json:"time"`
				} `json:"members"`
			} `json:"families"`
			Detections []struct {
				Time     time.Time `json:"time"`
				FamilyID string    `json:"family_id"`
				EventID  *string   `json:"event_id"`
			} `json:"detections"`
		}
		q := url.Values{"volcano": {volcano}, "start": {rfc(from)}, "end": {rfc(to)}}
		if err := h.get(ctx, h.Similarity, "/v1/families", q, &r); err != nil {
			return s, err
		}
		var times []time.Time
		for _, f := range r.Families {
			if in.Family == "" || in.Family == f.ID {
				for _, m := range f.Members {
					times = append(times, m.Time)
				}
			}
		}
		for _, d := range r.Detections {
			if d.EventID == nil && (in.Family == "" || in.Family == d.FamilyID) {
				times = append(times, d.Time)
			}
		}
		s = hourly(times, from, to, k.Unit)
	case "dvv":
		var r struct {
			T   []time.Time `json:"t"`
			DVV []*float64  `json:"dvv"`
		}
		q := url.Values{"volcano": {volcano}, "start": {rfc(from)}, "end": {rfc(to)}}
		if in.Pair != "" {
			q.Set("pair", in.Pair)
		}
		if err := h.get(ctx, h.Forecast, "/v1/dvv/series", q, &r); err != nil {
			return s, err
		}
		for i, t := range r.T {
			if i < len(r.DVV) && r.DVV[i] != nil {
				s.T, s.V = append(s.T, t), append(s.V, *r.DVV[i])
			}
		}
	}
	return s, nil
}

// hourly bins event times into hours over [from, to).
func hourly(times []time.Time, from, to time.Time, unit string) Series {
	start := from.UTC().Truncate(time.Hour)
	n := int(math.Ceil(to.Sub(start).Hours()))
	s := Series{Unit: unit, BinS: 3600, T: make([]time.Time, n), V: make([]float64, n)}
	for i := range s.T {
		s.T[i] = start.Add(time.Duration(i) * time.Hour)
	}
	for _, t := range times {
		if i := int(t.Sub(start) / time.Hour); i >= 0 && i < n {
			s.V[i]++
		}
	}
	return s
}

func (h *HTTPInputs) tiltStations(ctx context.Context, volcano string) ([]string, error) {
	var r struct {
		Stations []struct {
			Station string `json:"station"`
		} `json:"stations"`
	}
	if err := h.get(ctx, h.Deformation, "/v1/tilt/stations", url.Values{"volcano": {volcano}}, &r); err != nil {
		return nil, err
	}
	var out []string
	for _, s := range r.Stations {
		out = append(out, s.Station)
	}
	slices.Sort(out)
	return out, nil
}

func (h *HTTPInputs) Options(ctx context.Context, volcano string) InputOptions {
	o := InputOptions{Kinds: inputKinds, Stations: []string{}, Tilt: []string{}, Pairs: []string{}, EventTypes: []string{}, Families: []string{}, Sources: map[string]string{}}
	state := func(src, base string, err error) {
		switch {
		case base == "":
			o.Sources[src] = "not_configured"
		case err != nil:
			o.Sources[src] = "unavailable"
		default:
			o.Sources[src] = "ok"
		}
	}
	var doc wire.NetworkDocument
	err := h.get(ctx, h.Registry, "/v1/network", nil, &doc)
	state("registry", h.Registry, err)
	for _, s := range doc.Sites {
		if s.Kind == wire.SiteStation && s.Code != "" && s.RetiredAt == nil && slices.Contains(s.Monitors, volcano) &&
			(len(s.Disciplines) == 0 || slices.Contains(s.Disciplines, "seismic")) {
			o.Stations = append(o.Stations, s.NetworkCode+"."+s.Code)
		}
	}
	slices.Sort(o.Stations)
	tilt, err := h.tiltStations(ctx, volcano)
	o.Tilt = append(o.Tilt, tilt...)
	state("deformation", h.Deformation, err)
	var types struct {
		Types []struct {
			Code string `json:"code"`
		} `json:"types"`
	}
	err = h.get(ctx, h.Events, "/v1/event-types", nil, &types)
	state("events", h.Events, err)
	for _, t := range types.Types {
		o.EventTypes = append(o.EventTypes, t.Code)
	}
	var fams struct {
		Families []struct {
			ID string `json:"id"`
		} `json:"families"`
	}
	err = h.get(ctx, h.Similarity, "/v1/families", url.Values{"volcano": {volcano}}, &fams)
	state("similarity", h.Similarity, err)
	for _, f := range fams.Families {
		o.Families = append(o.Families, f.ID)
	}
	var pairs struct {
		Noise struct {
			Pairs []string `json:"pairs"`
		} `json:"noise"`
	}
	err = h.get(ctx, h.Forecast, "/v1/dvv/pairs", url.Values{"volcano": {volcano}}, &pairs)
	state("forecast", h.Forecast, err)
	o.Pairs = append(o.Pairs, pairs.Noise.Pairs...)
	state("fdsnws", h.FDSNWS, nil)
	state("gas", h.Gas, nil)
	return o
}
