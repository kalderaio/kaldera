package lahar

import (
	"math"
	"time"
)

// A series is one value per step; NaN where nothing was reported.
type series []float64

var missing = math.NaN()

func isMissing(v float64) bool { return math.IsNaN(v) }

const (
	// rainStep is the step rain is judged on.
	rainStep = 600 * time.Second
	// A rain event ends after dryHours without dryMM in any hour.
	dryHours = 3
	dryMM    = 0.5
	// antecedentHalfLife: older rain counts for less as deposits drain.
	antecedentHalfLife = 3.0
)

func val(v float64) float64 {
	if isMissing(v) {
		return 0
	}
	return v
}

func sum(xs series) float64 {
	s := 0.0
	for _, v := range xs {
		s += val(v)
	}
	return s
}

func lastSteps(xs series, n int) series { return xs[max(0, len(xs)-n):] }

// rolling totals over a window of n steps that ends at each step.
func rolling(xs series, n int) series {
	out := make(series, len(xs))
	run := 0.0
	for i, v := range xs {
		run += val(v)
		if i >= n {
			run -= val(xs[i-n])
		}
		if isMissing(v) {
			out[i] = missing
		} else {
			out[i] = math.Max(0, run)
		}
	}
	return out
}

// rainEvents are runs of rain separated by at least dryHours without dryMM in any hour.
func rainEvents(xs series, from time.Time, step time.Duration, minTotal float64) []RainEvent {
	perHour := float64(time.Hour / step)
	dryGap := int(math.Round(dryHours * perHour))
	wet := func(i int) bool { return val(xs[i])*perHour >= dryMM }
	out := []RainEvent{}
	start, lastWet := -1, -1
	closeEv := func(end int, ongoing bool) {
		slice := xs[start : end+1]
		total := sum(slice)
		if total < minTotal {
			return
		}
		hours := math.Max(step.Hours(), float64(end-start+1)*step.Hours())
		peak := 0.0
		for _, v := range slice {
			peak = math.Max(peak, val(v)*perHour)
		}
		out = append(out, RainEvent{Start: from.Add(time.Duration(start) * step), End: from.Add(time.Duration(end+1) * step), TotalMM: round1(total),
			DurationH: round1(hours), MeanMMH: round1(total / hours), PeakMMH: round1(peak), Ongoing: ongoing})
	}
	for i := range xs {
		if wet(i) {
			if start < 0 {
				start = i
			}
			lastWet = i
		} else if start >= 0 && i-lastWet >= dryGap {
			closeEv(lastWet, false)
			start = -1
		}
	}
	if start >= 0 {
		closeEv(lastWet, len(xs)-1-lastWet < dryGap)
	}
	return out
}

// effectiveAntecedent per day: the day's rain plus the previous value, halved every half-life.
func effectiveAntecedent(daily series) []float64 {
	k := math.Pow(0.5, 1/antecedentHalfLife)
	out := make([]float64, len(daily))
	e := 0.0
	for i, d := range daily {
		e = e*k + val(d)
		out[i] = round1(e)
	}
	return out
}

// totalsOf a series of rain per step that ends now and is at least a week long. The current event is the ongoing
// one, or none.
func totalsOf(xs series, from time.Time, step time.Duration) Totals {
	perHour := int(time.Hour / step)
	events := rainEvents(xs, from, step, 0.5)
	var current *RainEvent
	for i := len(events) - 1; i >= 0; i-- {
		if events[i].Ongoing {
			current = &events[i]
			break
		}
	}
	startIdx := len(xs)
	if current != nil {
		startIdx = int(current.Start.Sub(from) / step)
	}
	week := 7 * 24 * perHour
	ante := sum(xs[max(0, startIdx-week):startIdx])
	var days series
	for end := startIdx; end > 0 && len(days) < 30; end -= 24 * perHour {
		days = append(series{sum(xs[max(0, end-24*perHour):end])}, days...)
	}
	eff := effectiveAntecedent(days)
	t := Totals{
		IntensityMMH: round1(sum(lastSteps(xs, 1)) * float64(perHour)),
		R1h:          round1(sum(lastSteps(xs, perHour))),
		R3h:          round1(sum(lastSteps(xs, 3*perHour))),
		R24h:         round1(sum(lastSteps(xs, 24*perHour))),
		Antecedent7d: round1(ante),
	}
	if current != nil {
		t.EventMM, t.EventHours = current.TotalMM, current.DurationH
	}
	if len(eff) > 0 {
		t.EffectiveAntecedent = eff[len(eff)-1]
	}
	return t
}

// idIntensity is the intensity-duration curve: I = a·D^-b, with D at least ten minutes.
func idIntensity(c Curve, hours float64) float64 { return c.A * math.Pow(math.Max(hours, 1.0/6), -c.B) }

func level(v float64, p Pair) string {
	switch {
	case v >= p.Warning:
		return "warning"
	case v >= p.Watch:
		return "watch"
	}
	return "normal"
}

// rainReasons are the rain thresholds the totals cross, with the level each gives.
func rainReasons(t Totals, th Thresholds) []Reason {
	out := []Reason{}
	add := func(kind string, v float64, p Pair) {
		l := level(v, p)
		if l == "normal" {
			return
		}
		thr := p.Watch
		if l == "warning" {
			thr = p.Warning
		}
		out = append(out, Reason{Kind: kind, Level: l, Value: round1(v), Threshold: thr})
	}
	add("rain_1h", t.R1h, th.Rain1h)
	add("rain_3h", t.R3h, th.Rain3h)
	add("rain_24h", t.R24h, th.Rain24h)
	add("event_total", t.EventMM, th.Event)
	if t.EventHours > 0 {
		mean := t.EventMM / t.EventHours
		w := idIntensity(th.IDCurve.Warning, t.EventHours)
		a := idIntensity(th.IDCurve.Watch, t.EventHours)
		if mean >= w {
			out = append(out, Reason{Kind: "id_curve", Level: "warning", Value: round1(mean), Threshold: round1(w)})
		} else if mean >= a {
			out = append(out, Reason{Kind: "id_curve", Level: "watch", Value: round1(mean), Threshold: round1(a)})
		}
	}
	return out
}

func rainLevels(t Totals, th Thresholds) map[string]string {
	out := map[string]string{"rain_1h": "normal", "rain_3h": "normal", "rain_24h": "normal", "event_total": "normal", "id_curve": "normal"}
	for _, r := range rainReasons(t, th) {
		out[r.Kind] = r.Level
	}
	return out
}

// meanSeries is the mean of several gauges step by step; missing where none reported.
func meanSeries(list []series, n int) series {
	out := make(series, n)
	for i := range out {
		s, c := 0.0, 0
		for _, xs := range list {
			if i < len(xs) && !isMissing(xs[i]) {
				s += xs[i]
				c++
			}
		}
		if c == 0 {
			out[i] = missing
		} else {
			out[i] = s / float64(c)
		}
	}
	return out
}

func gapsOf(xs series, from time.Time, step time.Duration) []Gap {
	out := []Gap{}
	start := -1
	for i := 0; i <= len(xs); i++ {
		m := i < len(xs) && isMissing(xs[i])
		if m && start < 0 {
			start = i
		}
		if !m && start >= 0 {
			out = append(out, Gap{From: from.Add(time.Duration(start) * step), To: from.Add(time.Duration(i) * step)})
			start = -1
		}
	}
	return out
}

// resample to a coarser step by summing (rain) or taking the maximum (amplitude).
func resample(xs series, factor int, useMax bool) series {
	if factor <= 1 {
		return xs
	}
	var out series
	for i := 0; i < len(xs); i += factor {
		acc, n := 0.0, 0
		for _, v := range xs[i:min(len(xs), i+factor)] {
			if isMissing(v) {
				continue
			}
			if useMax {
				if n == 0 || v > acc {
					acc = v
				}
			} else {
				acc += v
			}
			n++
		}
		if n == 0 {
			out = append(out, missing)
		} else {
			out = append(out, acc)
		}
	}
	return out
}

func completeness(xs series) float64 {
	if len(xs) == 0 {
		return 0
	}
	n := 0
	for _, v := range xs {
		if !isMissing(v) {
			n++
		}
	}
	return round2(float64(n) / float64(len(xs)))
}

// nullable is a series as JSON: null where missing.
func nullable(xs series, round func(float64) float64) []*float64 {
	out := make([]*float64, len(xs))
	for i, v := range xs {
		if !isMissing(v) {
			out[i] = ptr(round(v))
		}
	}
	return out
}

// frontSpeed in m/s from the first and last station that saw the flow; nil with one station.
func frontSpeed(s []sightingAt) *float64 {
	if len(s) < 2 {
		return nil
	}
	first, last := s[0], s[len(s)-1]
	dt := last.onset.Sub(first.onset).Seconds()
	dx := (last.km - first.km) * 1000
	if dt <= 0 || dx <= 0 {
		return nil
	}
	return ptr(round1(dx / dt))
}

// defaultSpeed, m/s, is assumed when one station saw the flow: a typical lahar front on a volcano's lower slopes.
const defaultSpeed = 5.0

type sightingAt struct {
	km    float64
	onset time.Time
}

// arrivals: when the front reaches each point downstream of the first station.
func arrivals(points []Point, s []sightingAt, speed *float64, now time.Time) []Arrival {
	out := []Arrival{}
	if len(s) == 0 {
		return out
	}
	v := defaultSpeed
	if speed != nil {
		v = *speed
	}
	for _, p := range points {
		if p.DistanceKm < s[0].km {
			continue
		}
		eta := s[0].onset.Add(time.Duration((p.DistanceKm - s[0].km) * 1000 / v * float64(time.Second))).UTC().Truncate(time.Second)
		out = append(out, Arrival{PointID: p.ID, ETA: eta, Passed: !eta.After(now)})
	}
	return out
}

// seasonOf: lahars are counted per rainy season, a year starting in a month (1–12), named "2025/26"; a season
// starting in January is a calendar year.
func seasonOf(t time.Time, startMonth int) string {
	y, m := t.UTC().Year(), int(t.UTC().Month())
	if startMonth <= 1 {
		return itoa(y)
	}
	first := y
	if m < startMonth {
		first = y - 1
	}
	next := (first + 1) % 100
	s := itoa(next)
	if next < 10 {
		s = "0" + s
	}
	return itoa(first) + "/" + s
}
