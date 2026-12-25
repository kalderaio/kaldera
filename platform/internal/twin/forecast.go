package twin

import (
	"math"
	"sort"
	"time"
)

// Forecasts: a least-squares line through a daily series, projected forward with a prediction band, and the time it
// crosses a limit. Battery voltage is fitted to its nightly minimum, the others to their daily maximum, so the
// forecast follows the worst case.

const dayMs = 86_400_000.0

type sample struct {
	T float64 // milliseconds since the epoch
	V float64
}

type fit struct {
	slope, intercept, r2, sigma float64
	n                           int
	tMean, sxx                  float64
}

func fitLine(points []sample) *fit {
	n := len(points)
	if n < 3 {
		return nil
	}
	var tMean, vMean float64
	for _, p := range points {
		tMean += p.T
		vMean += p.V
	}
	tMean /= float64(n)
	vMean /= float64(n)
	var sxx, sxy, syy float64
	for _, p := range points {
		sxx += (p.T - tMean) * (p.T - tMean)
		sxy += (p.T - tMean) * (p.V - vMean)
		syy += (p.V - vMean) * (p.V - vMean)
	}
	if sxx == 0 {
		return nil
	}
	slope := sxy / sxx
	intercept := vMean - slope*tMean
	var sse float64
	for _, p := range points {
		r := p.V - (intercept + slope*p.T)
		sse += r * r
	}
	r2 := 1.0
	if syy != 0 {
		r2 = math.Max(0, 1-sse/syy)
	}
	return &fit{slope: slope, intercept: intercept, r2: r2, sigma: math.Sqrt(sse / math.Max(1, float64(n-2))), n: n, tMean: tMean, sxx: sxx}
}

func (f *fit) at(t float64) float64 { return f.intercept + f.slope*t }

// band is the half-width of the ~95 % prediction band at t: it grows with distance from the data.
func (f *fit) band(t float64) float64 {
	return 2 * f.sigma * math.Sqrt(1+1/float64(f.n)+(t-f.tMean)*(t-f.tMean)/f.sxx)
}

// maxAhead: a crossing further ahead than ten years says nothing, the trend is flat. Far enough out it is not even a
// time JSON can carry.
const maxAhead = 3650 * dayMs

// crossing is when the trend reaches level moving in direction, after `after`; nil when moving away or flat (see
// maxAhead). A series already past the level crosses at `after`.
func (f *fit) crossing(level float64, falling bool, after float64) *float64 {
	now := f.at(after)
	if (falling && now <= level) || (!falling && now >= level) {
		return &after
	}
	if (falling && f.slope >= 0) || (!falling && f.slope <= 0) {
		return nil
	}
	t := (level - f.intercept) / f.slope
	if t-after > maxAhead {
		return nil
	}
	return &t
}

// bucket keeps one value per bucket of width ms: the minimum or the maximum of the samples in it, at its middle.
func bucket(samples []sample, width float64, useMin bool) []sample {
	by := map[float64]float64{}
	for _, s := range samples {
		k := math.Floor(s.T/width)*width + width/2
		prev, ok := by[k]
		switch {
		case !ok:
			by[k] = s.V
		case useMin:
			by[k] = math.Min(prev, s.V)
		default:
			by[k] = math.Max(prev, s.V)
		}
	}
	out := make([]sample, 0, len(by))
	for t, v := range by {
		out = append(out, sample{t, v})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].T < out[j].T })
	return out
}

// confidence is 0–1: the fit's r², the length of history (two weeks for full weight) and how far ahead the crossing
// is.
func confidence(f *fit, historyDays float64, crossesAt *float64, now float64) float64 {
	history := math.Min(1, historyDays/14)
	ahead := 0.0
	if crossesAt != nil {
		ahead = math.Exp(-math.Max(0, *crossesAt-now) / (60 * dayMs))
	}
	return round(math.Max(0, math.Min(1, f.r2*history*(0.4+0.6*ahead))), 2)
}

type forecastResult struct {
	fit                          *fit
	projection                   []BandPoint
	crossesWarning, crossesFault *float64
	confidence                   float64
}

func msTime(t float64) time.Time { return time.UnixMilli(int64(t)).UTC() }

func forecastSeries(series []sample, historyDays, warning, fault float64, falling bool, now time.Time, horizonDays int) *forecastResult {
	f := fitLine(series)
	if f == nil {
		return nil
	}
	nowMs := float64(now.UnixMilli())
	r := &forecastResult{fit: f}
	for i := 0; i <= horizonDays; i++ {
		t := nowMs + float64(i)*dayMs
		v, b := f.at(t), f.band(t)
		r.projection = append(r.projection, BandPoint{T: msTime(t), V: round(v, 2), Lo: round(v-b, 2), Hi: round(v+b, 2)})
	}
	r.crossesWarning = f.crossing(warning, falling, nowMs)
	r.crossesFault = f.crossing(fault, falling, nowMs)
	first := r.crossesWarning
	if first == nil {
		first = r.crossesFault
	}
	r.confidence = confidence(f, historyDays, first, nowMs)
	return r
}

// actBy is the act-by date: the crossing less the days a field visit needs, never before now.
func actBy(crossesAt, now time.Time, leadDays int) time.Time {
	d := crossesAt.Add(-time.Duration(leadDays) * 24 * time.Hour)
	if d.Before(now) {
		return now
	}
	return d
}
