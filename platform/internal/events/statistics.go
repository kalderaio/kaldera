package events

import (
	"context"
	"fmt"
	"math"
	"net/http"
	"slices"
	"strconv"
	"time"
)

// Catalogue statistics: the frequency–magnitude distribution, the magnitude of completeness, the b-value (overall and
// over time) and the cumulative energy and Benioff strain.

const (
	binWidth          = 0.1
	mcCorrection      = 2 // bins added to the maximum-curvature Mc
	minAboveMc        = 50
	minWindowAboveMc  = 20
	maxStatEvents     = 200_000
	maxEnergySamples  = 5000
	defaultWindow     = 100
	defaultWindowStep = 10
)

// Statistics is the body of GET /v1/seismicity/statistics.
type Statistics struct {
	Volcano       string   `json:"volcano"`
	MagnitudeType string   `json:"magnitude_type"`
	Count         int      `json:"count"`
	FMD           FMD      `json:"fmd"`
	Mc            *float64 `json:"mc"`
	B             *float64 `json:"b"`
	BUncertainty  *float64 `json:"b_uncertainty"`
	A             *float64 `json:"a"`
	NAboveMc      int      `json:"n_above_mc"`
	Reason        string   `json:"reason"`
	BSeries       []BPoint `json:"b_series"`
	Energy        Energy   `json:"energy"`
}

// FMD is the frequency–magnitude distribution in 0.1 bins: counts per bin and the number at or above each.
type FMD struct {
	Bins       []float64 `json:"bins"`
	Counts     []int     `json:"counts"`
	Cumulative []int     `json:"cumulative"`
}

// BPoint is the b-value of one window of events, ending at its last event.
type BPoint struct {
	End          time.Time `json:"end"`
	B            float64   `json:"b"`
	BUncertainty float64   `json:"b_uncertainty"`
	Mc           float64   `json:"mc"`
	N            int       `json:"n"`
}

// Energy is the cumulative energy and Benioff strain per type, sampled at event times shared by every type.
type Energy struct {
	Times             []time.Time          `json:"times"`
	CumulativeJ       map[string][]float64 `json:"cumulative_j"`
	CumulativeBenioff map[string][]float64 `json:"cumulative_benioff"`
}

// statEvent is what the statistics need of an event.
type statEvent struct {
	time      time.Time
	typ       string
	magnitude *float64 // of the requested type
	energyJ   *float64
}

// binIndex is the 0.1 bin of m, rounding half up, as an integer number of tenths.
func binIndex(m float64) int { return int(math.Floor(m/binWidth + 0.5 + 1e-9)) }

func tenths(k int) float64 { return float64(k) / 10 }

func fmdOf(bins []int) FMD {
	out := FMD{Bins: []float64{}, Counts: []int{}, Cumulative: []int{}}
	if len(bins) == 0 {
		return out
	}
	lo, hi := slices.Min(bins), slices.Max(bins)
	out.Counts = make([]int, hi-lo+1)
	for _, k := range bins {
		out.Counts[k-lo]++
	}
	out.Cumulative = make([]int, len(out.Counts))
	n := 0
	for i := len(out.Counts) - 1; i >= 0; i-- {
		n += out.Counts[i]
		out.Cumulative[i] = n
	}
	for k := lo; k <= hi; k++ {
		out.Bins = append(out.Bins, tenths(k))
	}
	return out
}

// mcBin is the magnitude of completeness by maximum curvature (the most populated bin, the lowest on a tie) plus
// the correction, in tenths.
func mcBin(bins []int) int {
	counts := map[int]int{}
	for _, k := range bins {
		counts[k]++
	}
	best, top := 0, -1
	for k, c := range counts {
		if c > top || (c == top && k < best) {
			best, top = k, c
		}
	}
	return best + mcCorrection
}

// akiUtsu is the maximum-likelihood b-value of the binned magnitudes at or above mc, with the binning correction,
// its Shi and Bolt uncertainty, the a-value and how many magnitudes it used. With fewer than two, ok is false.
func akiUtsu(bins []int, mc int) (b, sigma, a float64, n int, ok bool) {
	sum := 0.0
	for _, k := range bins {
		if k >= mc {
			sum += tenths(k)
			n++
		}
	}
	if n < 2 {
		return 0, 0, 0, n, false
	}
	mean := sum / float64(n)
	m0 := tenths(mc)
	b = math.Log10(math.E) / (mean - (m0 - binWidth/2))
	ss := 0.0
	for _, k := range bins {
		if k >= mc {
			d := tenths(k) - mean
			ss += d * d
		}
	}
	sigma = 2.3 * b * b * math.Sqrt(ss/float64(n*(n-1)))
	a = math.Log10(float64(n)) + b*m0
	return b, sigma, a, n, true
}

// bSeries is the b-value over windows of window events, stepping step, each with its own Mc. evs are in time order
// and all have a magnitude; windows with fewer than minWindowAboveMc magnitudes at or above their Mc are left out.
func bSeries(evs []statEvent, window, step int) []BPoint {
	out := []BPoint{}
	bins := make([]int, len(evs))
	for i, e := range evs {
		bins[i] = binIndex(*e.magnitude)
	}
	for s := 0; s+window <= len(evs); s += step {
		w := bins[s : s+window]
		mc := mcBin(w)
		b, sigma, _, n, ok := akiUtsu(w, mc)
		if !ok || n < minWindowAboveMc {
			continue
		}
		out = append(out, BPoint{End: evs[s+window-1].time, B: b, BUncertainty: sigma, Mc: tenths(mc), N: n})
	}
	return out
}

// energySeries accumulates energy and its square root per type over evs (in time order), sampled at the times of
// events with an energy: every one, or evenly spaced ones and always the last when there are more than maxSamples.
func energySeries(evs []statEvent, maxSamples int) Energy {
	out := Energy{Times: []time.Time{}, CumulativeJ: map[string][]float64{}, CumulativeBenioff: map[string][]float64{}}
	var withEnergy []statEvent
	for _, e := range evs {
		if e.energyJ != nil && *e.energyJ >= 0 {
			withEnergy = append(withEnergy, e)
		}
	}
	n := len(withEnergy)
	if n == 0 {
		return out
	}
	every := (n + maxSamples - 1) / maxSamples
	sumJ, sumB := map[string]float64{}, map[string]float64{}
	for _, e := range withEnergy {
		sumJ[e.typ], sumB[e.typ] = 0, 0
	}
	for i, e := range withEnergy {
		sumJ[e.typ] += *e.energyJ
		sumB[e.typ] += math.Sqrt(*e.energyJ)
		if (i+1)%every != 0 && i != n-1 {
			continue
		}
		out.Times = append(out.Times, e.time)
		for t := range sumJ {
			out.CumulativeJ[t] = append(out.CumulativeJ[t], sumJ[t])
			out.CumulativeBenioff[t] = append(out.CumulativeBenioff[t], sumB[t])
		}
	}
	return out
}

// statistics computes everything over evs (in time order) for one magnitude type.
func statistics(evs []statEvent, window, step int) Statistics {
	var st Statistics
	var withMag []statEvent
	var bins []int
	for _, e := range evs {
		if e.magnitude != nil {
			withMag = append(withMag, e)
			bins = append(bins, binIndex(*e.magnitude))
		}
	}
	st.Count = len(withMag)
	st.FMD = fmdOf(bins)
	st.BSeries = []BPoint{}
	st.Energy = energySeries(evs, maxEnergySamples)
	if len(bins) == 0 {
		st.Reason = "no events with a magnitude of this type"
		return st
	}
	mc := mcBin(bins)
	mcv := tenths(mc)
	st.Mc = &mcv
	b, sigma, a, n, ok := akiUtsu(bins, mc)
	st.NAboveMc = n
	if !ok || n < minAboveMc {
		st.Reason = fmt.Sprintf("only %d events at or above Mc; a b-value needs %d", n, minAboveMc)
	} else {
		st.B, st.BUncertainty, st.A = &b, &sigma, &a
	}
	st.BSeries = bSeries(withMag, window, step)
	return st
}

// magnitudeOf is the event's magnitude of type t: from its magnitudes, else its preferred magnitude if of that type.
func magnitudeOf(t string, ms []MagnitudeEntry, preferred *float64, preferredType string) *float64 {
	for _, m := range ms {
		if m.Type == t {
			v := m.Value
			return &v
		}
	}
	if preferred != nil && preferredType == t {
		return preferred
	}
	return nil
}

// statEvents reads the events (not deleted, not rejected) of a volcano in [start, end), oldest first.
func (s *Store) statEvents(ctx context.Context, catalogue string, v Volcano, start, end time.Time, types []string, magType string) ([]statEvent, error) {
	sql := `SELECT time, type, magnitude, magnitude_type, magnitudes, energy_j FROM events
		WHERE catalogue = $1 AND volcano = $2 AND deleted_at IS NULL AND time >= $3 AND time < $4 AND evaluation_status <> 'rejected'`
	args := []any{catalogue, v.ID, start, end}
	if len(types) > 0 {
		args = append(args, types)
		sql += ` AND type = ANY($5)`
	}
	args = append(args, maxStatEvents+1)
	rows, err := s.db.Query(ctx, sql+fmt.Sprintf(` ORDER BY time, id LIMIT $%d`, len(args)), args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []statEvent
	for rows.Next() {
		var e statEvent
		var mag *float64
		var mt string
		var ms []MagnitudeEntry
		if err := rows.Scan(&e.time, &e.typ, &mag, &mt, &ms, &e.energyJ); err != nil {
			return nil, err
		}
		e.time = e.time.UTC()
		e.magnitude = magnitudeOf(magType, ms, mag, mt)
		out = append(out, e)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if len(out) > maxStatEvents {
		return nil, invalid("more than %d events; choose a shorter range", maxStatEvents)
	}
	return out, nil
}

func intParam(q string, def, lo, hi int, name string) (int, error) {
	if q == "" {
		return def, nil
	}
	n, err := strconv.Atoi(q)
	if err != nil || n < lo || n > hi {
		return 0, invalid("%s must be %d to %d", name, lo, hi)
	}
	return n, nil
}

func (a *API) statistics(w http.ResponseWriter, r *http.Request) {
	t, ok := a.Auth.Require(w, r, anyToken)
	if !ok {
		return
	}
	q := r.URL.Query()
	c, _, err := a.permit(r.Context(), t, q.Get("catalogue"), permCatalogueGet)
	if err != nil {
		fail(w, err)
		return
	}
	v, err := a.volcano(q.Get("volcano"))
	if err != nil {
		fail(w, err)
		return
	}
	end, err := timeParam(q.Get("end"), time.Now().UTC())
	if err != nil {
		fail(w, err)
		return
	}
	start, err := timeParam(q.Get("start"), end.AddDate(0, 0, -30))
	if err != nil {
		fail(w, err)
		return
	}
	if !start.Before(end) {
		fail(w, invalid("start must be before end"))
		return
	}
	magType := q.Get("magnitude_type")
	if magType == "" {
		magType = v.Magnitude.Order[0]
	}
	if !magTypeRe.MatchString(magType) {
		fail(w, invalid("magnitude_type must be 1 to 8 letters"))
		return
	}
	window, err := intParam(q.Get("window"), defaultWindow, 20, 1000, "window")
	if err != nil {
		fail(w, err)
		return
	}
	step, err := intParam(q.Get("step"), defaultWindowStep, 1, window, "step")
	if err != nil {
		fail(w, err)
		return
	}
	var types []string
	for _, t := range q["type"] {
		types = append(types, list(t)...)
	}
	evs, err := a.Store.statEvents(r.Context(), c.ID, v, start, end, types, magType)
	if err != nil {
		fail(w, err)
		return
	}
	st := statistics(evs, window, step)
	st.Volcano, st.MagnitudeType = v.ID, magType
	writeJSON(w, http.StatusOK, st)
}
