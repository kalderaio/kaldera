package alarms

import (
	"math"
	"sort"
	"time"
)

// Series is one input's samples in time order. A count series (BinS > 0) holds the events in each bin starting at T.
type Series struct {
	T    []time.Time `json:"t"`
	V    []float64   `json:"v"`
	Unit string      `json:"unit"`
	BinS int         `json:"bin_s"`
}

func (s Series) Len() int { return len(s.T) }

// sorted drops non-finite samples and orders the rest by time.
func (s Series) sorted() Series {
	out := Series{Unit: s.Unit, BinS: s.BinS}
	idx := make([]int, 0, len(s.T))
	for i := range s.T {
		if i < len(s.V) && !math.IsNaN(s.V[i]) && !math.IsInf(s.V[i], 0) {
			idx = append(idx, i)
		}
	}
	sort.SliceStable(idx, func(a, b int) bool { return s.T[idx[a]].Before(s.T[idx[b]]) })
	for _, i := range idx {
		out.T = append(out.T, s.T[i])
		out.V = append(out.V, s.V[i])
	}
	return out
}

// window is a series prepared for many window queries: prefix sums of v, t, t², t·v (t in days from the first sample).
type window struct {
	s                Series
	t0               time.Time
	sv, st, stt, stv []float64
	x                []float64
}

func prepare(s Series) *window {
	s = s.sorted()
	w := &window{s: s}
	n := len(s.T)
	w.sv, w.st, w.stt, w.stv, w.x = make([]float64, n+1), make([]float64, n+1), make([]float64, n+1), make([]float64, n+1), make([]float64, n)
	if n > 0 {
		w.t0 = s.T[0]
	}
	for i := 0; i < n; i++ {
		x := s.T[i].Sub(w.t0).Hours() / 24
		w.x[i] = x
		v := s.V[i]
		w.sv[i+1] = w.sv[i] + v
		w.st[i+1] = w.st[i] + x
		w.stt[i+1] = w.stt[i] + x*x
		w.stv[i+1] = w.stv[i] + x*v
	}
	return w
}

// span returns the sample indices [i, j) with from < t <= to. A count bin is placed at its end.
func (w *window) span(from, to time.Time) (int, int) {
	off := time.Duration(w.s.BinS) * time.Second
	i := sort.Search(len(w.s.T), func(k int) bool { return w.s.T[k].Add(off).After(from) })
	j := sort.Search(len(w.s.T), func(k int) bool { return w.s.T[k].Add(off).After(to) })
	return i, j
}

// Measures a condition can take over its window.
var measures = []string{"count", "mean", "max", "min", "last", "rate", "ratio"}

// measure is the value of m over (at − win, at], or NaN when the window has too little data.
func (w *window) measure(m string, at time.Time, win, baseline time.Duration) float64 {
	i, j := w.span(at.Add(-win), at)
	n := j - i
	if n == 0 {
		return math.NaN()
	}
	switch m {
	case "count":
		return w.sv[j] - w.sv[i]
	case "mean":
		return (w.sv[j] - w.sv[i]) / float64(n)
	case "max", "min":
		best := w.s.V[i]
		for k := i + 1; k < j; k++ {
			if (m == "max" && w.s.V[k] > best) || (m == "min" && w.s.V[k] < best) {
				best = w.s.V[k]
			}
		}
		return best
	case "last":
		return w.s.V[j-1]
	case "rate":
		if n < 2 {
			return math.NaN()
		}
		fn := float64(n)
		st, stt := w.st[j]-w.st[i], w.stt[j]-w.stt[i]
		sv, stv := w.sv[j]-w.sv[i], w.stv[j]-w.stv[i]
		den := fn*stt - st*st
		if den <= 1e-12 {
			return math.NaN()
		}
		return (fn*stv - st*sv) / den
	case "ratio":
		bi, bj := w.span(at.Add(-win-baseline), at.Add(-win))
		if bj-bi == 0 {
			return math.NaN()
		}
		base := (w.sv[bj] - w.sv[bi]) / float64(bj-bi)
		cur := (w.sv[j] - w.sv[i]) / float64(n)
		if base == 0 {
			if cur == 0 {
				return 1
			}
			return math.Inf(1)
		}
		return cur / base
	}
	return math.NaN()
}

func compare(op string, v, threshold float64) bool {
	if math.IsNaN(v) {
		return false
	}
	switch op {
	case ">":
		return v > threshold
	case ">=":
		return v >= threshold
	case "<":
		return v < threshold
	case "<=":
		return v <= threshold
	}
	return false
}

func hours(h float64) time.Duration { return time.Duration(h * float64(time.Hour)) }

// baselineOf is a ratio condition's baseline window: as set, else four windows.
func (c Condition) baselineOf() time.Duration {
	if c.BaselineH > 0 {
		return hours(c.BaselineH)
	}
	return 4 * hours(c.WindowH)
}

// lookback is how much data before an evaluation time the condition reads.
func (c Condition) lookback() time.Duration {
	d := hours(c.WindowH)
	if c.Measure == "ratio" {
		d += c.baselineOf()
	}
	return d
}

func (r Criterion) lookback() time.Duration {
	var d time.Duration
	for _, c := range r.Conditions {
		d = max(d, c.lookback())
	}
	return d + hours(r.HoldH)
}

// met is whether enough conditions hold.
func (r Criterion) met(ok []bool) bool {
	n := 0
	for _, x := range ok {
		if x {
			n++
		}
	}
	switch r.Match {
	case "any":
		return n > 0
	case "at_least":
		return n >= r.AtLeast
	}
	return n == len(ok) && n > 0
}

// Replay is a rule evaluated at each step of [Start, End].
type Replay struct {
	Times []time.Time
	// Values[c][i] is condition c's measure at step i (NaN: no data); Met[c][i] whether it held.
	Values [][]float64
	Met    [][]bool
	// Fired[i]: enough conditions held at step i and through the hold before it.
	Fired    []bool
	Episodes []Episode
}

// Episode is a run of steps where the rule fired; End is nil when it still fires at the last step.
type Episode struct {
	Start time.Time  `json:"start"`
	End   *time.Time `json:"end"`
	Steps int        `json:"steps"`
	// Peak is the most conditions met at once during the episode.
	Peak int `json:"peak"`
}

// replay evaluates r over [start, end] every step, with series[c] the data of condition c.
func replay(r Criterion, series []Series, start, end time.Time, step time.Duration) Replay {
	var out Replay
	for t := start; !t.After(end); t = t.Add(step) {
		out.Times = append(out.Times, t)
	}
	n := len(out.Times)
	out.Values, out.Met = make([][]float64, len(r.Conditions)), make([][]bool, len(r.Conditions))
	for ci, c := range r.Conditions {
		var w *window
		if ci < len(series) {
			w = prepare(series[ci])
		} else {
			w = prepare(Series{})
		}
		vals, met := make([]float64, n), make([]bool, n)
		for i, t := range out.Times {
			vals[i] = w.measure(c.Measure, t, hours(c.WindowH), c.baselineOf())
			met[i] = compare(c.Op, vals[i], c.Value)
		}
		out.Values[ci], out.Met[ci] = vals, met
	}
	raw := make([]bool, n)
	count := make([]int, n)
	ok := make([]bool, len(r.Conditions))
	for i := range out.Times {
		for ci := range r.Conditions {
			ok[ci] = out.Met[ci][i]
			if ok[ci] {
				count[i]++
			}
		}
		raw[i] = r.met(ok)
	}
	out.Fired = make([]bool, n)
	hold := hours(r.HoldH)
	run := time.Time{}
	for i, t := range out.Times {
		if !raw[i] {
			run = time.Time{}
			continue
		}
		if run.IsZero() {
			run = t
		}
		out.Fired[i] = t.Sub(run) >= hold
	}
	for i := 0; i < n; i++ {
		if !out.Fired[i] {
			continue
		}
		e := Episode{Start: out.Times[i]}
		for ; i < n && out.Fired[i]; i++ {
			e.Steps++
			e.Peak = max(e.Peak, count[i])
		}
		if i < n {
			end := out.Times[i]
			e.End = &end
		}
		out.Episodes = append(out.Episodes, e)
	}
	return out
}

// ConditionState is one condition evaluated now.
type ConditionState struct {
	Value  *float64 `json:"value"`
	Met    bool     `json:"met"`
	NoData bool     `json:"no_data"`
	Error  string   `json:"error,omitempty"`
}

// evaluate is the rule at one time: each condition's state and whether it fires (through its hold, sampled every
// quarter hour).
func evaluate(r Criterion, series []Series, at time.Time) ([]ConditionState, bool) {
	hold, step := hours(r.HoldH), time.Hour
	if hold > 0 {
		n := int(math.Ceil(float64(hold) / float64(15*time.Minute)))
		step = hold / time.Duration(n)
	}
	rp := replay(r, series, at.Add(-hold), at, step)
	last := len(rp.Times) - 1
	out := make([]ConditionState, len(r.Conditions))
	for ci := range r.Conditions {
		v := rp.Values[ci][last]
		cs := ConditionState{Met: rp.Met[ci][last], NoData: math.IsNaN(v)}
		if !math.IsNaN(v) && !math.IsInf(v, 0) {
			x := round(v, 4)
			cs.Value = &x
		}
		out[ci] = cs
	}
	return out, rp.Fired[last]
}

func round(v float64, digits int) float64 {
	p := math.Pow(10, float64(digits))
	return math.Round(v*p) / p
}
