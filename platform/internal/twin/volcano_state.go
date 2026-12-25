package twin

import (
	"context"
	"math"
	"slices"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/wire"
)

// VolcanoState is a volcano's fused state over a window, every measure on the same bins.
type VolcanoState struct {
	Volcano     VolcanoInfo     `json:"volcano"`
	From        time.Time       `json:"from"`
	To          time.Time       `json:"to"`
	Step        string          `json:"step"`
	Times       []time.Time     `json:"times"`
	Seismicity  SeismicityPart  `json:"seismicity"`
	BValue      BValuePart      `json:"b_value"`
	RSAM        StreamPart      `json:"rsam"`
	Spectral    StreamPart      `json:"spectral"`
	Deformation DeformationPart `json:"deformation"`
	Alert       AlertPart       `json:"alert"`
	Gas         Part            `json:"gas"`
	Thermal     ThermalPart     `json:"thermal"`
}

type SeismicityPart struct {
	Part
	Types   []string             `json:"types"`
	Counts  map[string][]float64 `json:"counts"`
	Total   []float64            `json:"total"`
	EnergyJ []float64            `json:"energy_j"`
}

type BPoint struct {
	T            time.Time `json:"t"`
	B            float64   `json:"b"`
	BUncertainty float64   `json:"b_uncertainty"`
	Mc           float64   `json:"mc"`
	N            int       `json:"n"`
}

type BValuePart struct {
	Part
	MagnitudeType string   `json:"magnitude_type"`
	B             *float64 `json:"b"`
	BUncertainty  *float64 `json:"b_uncertainty"`
	Mc            *float64 `json:"mc"`
	Events        int      `json:"events"`
	// Reason is the events service's word for a missing b-value: too few events at or above completeness, or none
	// with a magnitude.
	Reason string   `json:"reason"`
	Series []BPoint `json:"series"`
}

// StationSeries is one station's measure per bin (nil where there is no data): the background level (the median of
// the window's lowest values) and its peak.
type StationSeries struct {
	Station string     `json:"station"`
	SID     string     `json:"sid"`
	Level   []*float64 `json:"level"`
	Peak    []*float64 `json:"peak"`
}

type StreamPart struct {
	Part
	Stations []StationSeries `json:"stations"`
}

type StationDisplacement struct {
	Station  string     `json:"station"`
	RadialMM []*float64 `json:"radial_mm"`
	UpMM     []*float64 `json:"up_mm"`
}

type ModelMark struct {
	ID        string    `json:"id"`
	Name      string    `json:"name"`
	Title     string    `json:"title"`
	Kind      string    `json:"kind"`
	CreatedAt time.Time `json:"created_at"`
	Preferred bool      `json:"preferred"`
	DepthKm   float64   `json:"depth_km"`
	DV        float64   `json:"dv_m3_per_yr"`
}

type DeformationPart struct {
	Part
	Stations []StationDisplacement `json:"stations"`
	// RadialRate is the network's mean radial velocity over the 30 days to each bin, mm/yr: positive is the
	// network moving away from the summit (inflation).
	RadialRate []*float64  `json:"radial_rate_mm_yr"`
	Models     []ModelMark `json:"models"`
}

type AlertPart struct {
	Part
	Current *string       `json:"current"`
	Since   *time.Time    `json:"since"`
	Levels  []*string     `json:"levels"`
	Changes []LevelChange `json:"changes"`
}

const maxBins = 2000

func (s *Service) getVolcanoState(c *volcanoCall) (int, any, error) {
	now := s.now()
	to, err := parseTime(c.call, "to", now)
	if err != nil {
		return 0, nil, err
	}
	if to.After(now) {
		to = now
	}
	from, err := parseTime(c.call, "from", to.Add(-30*24*time.Hour))
	if err != nil {
		return 0, nil, err
	}
	if !from.Before(to) {
		return 0, nil, fail(400, "from must be before to")
	}
	if to.Sub(from) > 366*24*time.Hour {
		return 0, nil, fail(400, "the window is at most 366 days")
	}
	step := c.r.URL.Query().Get("step")
	if step == "" {
		step = "hour"
		if to.Sub(from) > 7*24*time.Hour {
			step = "day"
		}
	}
	var d time.Duration
	switch step {
	case "hour":
		d = time.Hour
	case "day":
		d = 24 * time.Hour
	default:
		return 0, nil, fail(400, "step is hour or day")
	}
	from = from.Truncate(d)
	n := int(math.Ceil(float64(to.Sub(from)) / float64(d)))
	if n > maxBins {
		return 0, nil, fail(400, "at most %d bins; use a longer step", maxBins)
	}
	b := bins{from: from, step: d, n: n}
	st := &VolcanoState{From: from, To: to, Step: step, Times: b.times(), Gas: Part{PartLater}}
	doc := s.doc()
	st.Volcano = s.volcanoInfo(c.ctx(), doc, c.volcano, c.access)
	ctx := c.ctx()
	var wg sync.WaitGroup
	run := func(fn func()) {
		wg.Add(1)
		go func() { defer wg.Done(); fn() }()
	}
	run(func() { st.Seismicity = s.seismicityPart(ctx, c, b, to) })
	run(func() { st.BValue = s.bValuePart(ctx, c, from, to) })
	run(func() { st.RSAM = s.streamPart(ctx, c, doc, b, to, "RS", 1) })
	run(func() { st.Spectral = s.streamPart(ctx, c, doc, b, to, "FI", 1000) })
	run(func() { st.Deformation = s.deformationPart(ctx, c, b, to) })
	run(func() { st.Alert = s.alertPart(ctx, c, b) })
	run(func() { st.Thermal = s.thermalPart(ctx, c, b, to) })
	wg.Wait()
	return 200, st, nil
}

type bins struct {
	from time.Time
	step time.Duration
	n    int
}

func (b bins) times() []time.Time {
	out := make([]time.Time, b.n)
	for i := range out {
		out[i] = b.from.Add(time.Duration(i) * b.step)
	}
	return out
}

func (b bins) index(t time.Time) int {
	if t.Before(b.from) {
		return -1
	}
	i := int(t.Sub(b.from) / b.step)
	if i >= b.n {
		return -1
	}
	return i
}

func (s *Service) seismicityPart(ctx context.Context, c *volcanoCall, b bins, to time.Time) SeismicityPart {
	out := SeismicityPart{Types: []string{}, Counts: map[string][]float64{}, Total: make([]float64, b.n), EnergyJ: make([]float64, b.n)}
	if !c.access.catalogue {
		out.Part = Part{PartForbidden}
		return out
	}
	r, err := fetch(s, key("seismicity", c.volcano.ID, b.from, to.Truncate(time.Minute)), func() (*Seismicity, error) {
		return s.vsrc().Seismicity(ctx, s.catalogue(), c.volcano.ID, b.from, to)
	})
	out.Part = partFor(true, err)
	if err != nil {
		return out
	}
	out.Types = append(out.Types, r.Types...)
	for _, typ := range r.Types {
		row := make([]float64, b.n)
		for j, t := range r.Bins {
			if i := b.index(t); i >= 0 && j < len(r.Counts[typ]) {
				row[i] += r.Counts[typ][j]
				out.Total[i] += r.Counts[typ][j]
				if j < len(r.EnergyJ[typ]) {
					out.EnergyJ[i] += r.EnergyJ[typ][j]
				}
			}
		}
		out.Counts[typ] = row
	}
	return out
}

func (s *Service) bValuePart(ctx context.Context, c *volcanoCall, from, to time.Time) BValuePart {
	out := BValuePart{Series: []BPoint{}}
	if !c.access.catalogue {
		out.Part = Part{PartForbidden}
		return out
	}
	r, err := fetch(s, key("statistics", c.volcano.ID, from, to.Truncate(time.Minute)), func() (*SeismicStats, error) {
		return s.vsrc().Statistics(ctx, s.catalogue(), c.volcano.ID, from, to)
	})
	out.Part = partFor(true, err)
	if err != nil {
		return out
	}
	out.MagnitudeType, out.B, out.BUncertainty, out.Mc, out.Events, out.Reason = r.MagnitudeType, r.B, r.BUncertainty, r.Mc, r.Count, r.Reason
	for _, w := range r.BSeries {
		out.Series = append(out.Series, BPoint{T: w.End, B: w.B, BUncertainty: w.BUncertainty, Mc: w.Mc, N: w.N})
	}
	return out
}

// streamPart reads one derived stream per station (RS for RSAM, FI for the frequency index) and reduces it to the
// bins. scale divides stored values (the frequency index is stored ×1000).
func (s *Service) streamPart(ctx context.Context, c *volcanoCall, doc *wire.NetworkDocument, b bins, to time.Time, loc string, scale float64) StreamPart {
	out := StreamPart{Stations: []StationSeries{}}
	sites := volcanoStations(doc, c.volcano.ID)
	var mu sync.Mutex
	var wg sync.WaitGroup
	var firstErr error
	readable := 0
	for _, st := range sites {
		sid := "FDSN:" + strings.Join([]string{st.NetworkCode, st.Code, loc, "U", "X", "Z"}, "_")
		if !c.access.stream(sid) {
			continue
		}
		readable++
		wg.Add(1)
		go func(code, sid string) {
			defer wg.Done()
			points := b.n * 4
			if points > 5000 {
				points = 5000
			}
			pts, err := fetch(s, key("series", sid, b.from, to.Truncate(time.Minute), points), func() ([]SeriesPoint, error) {
				return s.vsrc().Series(ctx, sid, b.from, to, points)
			})
			mu.Lock()
			defer mu.Unlock()
			if err != nil {
				if firstErr == nil {
					firstErr = err
				}
				return
			}
			if len(pts) == 0 {
				return
			}
			level, peak := reduceSeries(pts, b, scale)
			out.Stations = append(out.Stations, StationSeries{Station: code, SID: sid, Level: level, Peak: peak})
		}(st.Code, sid)
	}
	wg.Wait()
	slices.SortFunc(out.Stations, func(a, b StationSeries) int { return strings.Compare(a.Station, b.Station) })
	switch {
	case readable == 0:
		out.Part = Part{PartForbidden}
	case len(out.Stations) == 0 && firstErr != nil:
		out.Part = partFor(true, firstErr)
	default:
		out.Part = Part{PartOK}
	}
	return out
}

// reduceSeries gives each bin the median of its buckets' low values (the background, robust to transients) and the
// highest value.
func reduceSeries(pts []SeriesPoint, b bins, scale float64) (level, peak []*float64) {
	lows := make([][]float64, b.n)
	highs := make([]*float64, b.n)
	for _, p := range pts {
		i := b.index(p.T)
		if i < 0 {
			continue
		}
		lo, hi := p.Min, p.Max
		if p.V != nil {
			lo, hi = p.V, p.V
		}
		if lo == nil || hi == nil {
			continue
		}
		lows[i] = append(lows[i], *lo/scale)
		if v := *hi / scale; highs[i] == nil || v > *highs[i] {
			highs[i] = &v
		}
	}
	level = make([]*float64, b.n)
	for i, l := range lows {
		if len(l) > 0 {
			v := round(median(l), 3)
			level[i] = &v
		}
	}
	for _, h := range highs {
		if h != nil {
			*h = round(*h, 3)
		}
	}
	return level, highs
}

func median(v []float64) float64 {
	s := slices.Clone(v)
	sort.Float64s(s)
	if len(s)%2 == 1 {
		return s[len(s)/2]
	}
	return (s[len(s)/2-1] + s[len(s)/2]) / 2
}

func (s *Service) deformationPart(ctx context.Context, c *volcanoCall, b bins, to time.Time) DeformationPart {
	out := DeformationPart{Stations: []StationDisplacement{}, RadialRate: make([]*float64, b.n), Models: []ModelMark{}}
	if !c.access.deformation {
		out.Part = Part{PartForbidden}
		return out
	}
	net, err := s.deformationFor(ctx, c.volcano.ID)
	if err != nil {
		out.Part = partFor(true, err)
		return out
	}
	out.Part = Part{PartOK}
	if models, err := s.sourceModels(ctx, c.volcano.ID); err == nil {
		for _, m := range models {
			out.Models = append(out.Models, modelMark(m))
		}
	}
	// The rate needs 30 days before the first bin.
	start := b.from.Add(-30 * 24 * time.Hour)
	type daily struct {
		t      time.Time
		radial float64
	}
	var mu sync.Mutex
	var wg sync.WaitGroup
	perStation := map[string][]daily{}
	for _, st := range net.Stations {
		if st.Role != "monitoring" {
			continue
		}
		e, n := toLocal(st.Lon, st.Lat, net.Volcano.Lon, net.Volcano.Lat)
		r := math.Hypot(e, n)
		if r < 1 {
			continue
		}
		wg.Add(1)
		go func(code string, ue, un float64) {
			defer wg.Done()
			sol, err := fetch(s, key("solutions", c.volcano.ID, code, start.Truncate(time.Hour), to.Truncate(time.Hour)), func() (*Solutions, error) {
				return s.vsrc().Solutions(ctx, c.volcano.ID, code, start, to)
			})
			if err != nil || sol == nil {
				return
			}
			radial := make([]*float64, b.n)
			up := make([]*float64, b.n)
			var days []daily
			var r0, u0 *float64
			for k, t := range sol.T {
				if k >= len(sol.E) || k >= len(sol.N) || k >= len(sol.U) || sol.E[k] == nil || sol.N[k] == nil || sol.U[k] == nil {
					continue
				}
				rad := *sol.E[k]*ue + *sol.N[k]*un
				days = append(days, daily{t, rad})
				i := b.index(t)
				if i < 0 {
					continue
				}
				if r0 == nil {
					r0, u0 = &rad, sol.U[k]
				}
				rv, uv := round(rad-*r0, 2), round(*sol.U[k]-*u0, 2)
				radial[i], up[i] = &rv, &uv
			}
			mu.Lock()
			perStation[code] = days
			out.Stations = append(out.Stations, StationDisplacement{Station: code, RadialMM: radial, UpMM: up})
			mu.Unlock()
		}(st.Code, e/r, n/r)
	}
	wg.Wait()
	slices.SortFunc(out.Stations, func(a, b StationDisplacement) int { return strings.Compare(a.Station, b.Station) })
	for i, t := range b.times() {
		end := t.Add(b.step)
		var rates []float64
		for _, days := range perStation {
			var xs, ys []float64
			for _, d := range days {
				if !d.t.Before(end.Add(-30*24*time.Hour)) && d.t.Before(end) {
					xs = append(xs, d.t.Sub(end).Hours()/24/365.25)
					ys = append(ys, d.radial)
				}
			}
			if len(xs) >= 10 {
				if slope, ok := slopeOf(xs, ys); ok {
					rates = append(rates, slope)
				}
			}
		}
		if len(rates) > 0 {
			var sum float64
			for _, r := range rates {
				sum += r
			}
			v := round(sum/float64(len(rates)), 1)
			out.RadialRate[i] = &v
		}
	}
	return out
}

func slopeOf(xs, ys []float64) (float64, bool) {
	var mx, my float64
	for i := range xs {
		mx += xs[i]
		my += ys[i]
	}
	mx /= float64(len(xs))
	my /= float64(len(xs))
	var sxy, sxx float64
	for i := range xs {
		sxy += (xs[i] - mx) * (ys[i] - my)
		sxx += (xs[i] - mx) * (xs[i] - mx)
	}
	if sxx == 0 {
		return 0, false
	}
	return sxy / sxx, true
}

func modelMark(m SourceModel) ModelMark {
	return ModelMark{ID: m.ID, Name: m.Name, Title: m.Title, Kind: m.Kind, CreatedAt: m.CreatedAt, Preferred: m.Preferred, DepthKm: m.Source.DepthKm, DV: m.Source.DVM3PerYr}
}

func (s *Service) alertPart(ctx context.Context, c *volcanoCall, b bins) AlertPart {
	out := AlertPart{Levels: make([]*string, b.n), Changes: []LevelChange{}}
	if !c.access.assessments {
		out.Part = Part{PartForbidden}
		return out
	}
	lv, err := s.levels(ctx, c.volcano.ID)
	out.Part = partFor(true, err)
	if err != nil {
		return out
	}
	if lv.Current != nil {
		out.Current, out.Since = &lv.Current.Level, &lv.Current.Since
	}
	changes := slices.Clone(lv.History)
	slices.SortFunc(changes, func(a, b LevelChange) int { return a.At.Compare(b.At) })
	out.Changes = append(out.Changes, changes...)
	for i, t := range b.times() {
		end := t.Add(b.step)
		for _, ch := range changes {
			if ch.At.Before(end) {
				lvl := ch.Level
				out.Levels[i] = &lvl
			}
		}
	}
	return out
}
