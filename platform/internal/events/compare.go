package events

// Comparing two catalogues over a period: which events both have, how their types agree, how their picks differ.

import (
	"math"
	"net/http"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"
)

const maxCompare = 20_000

// Comparison is the body of GET /v1/catalogues/{id}/compare. Left is the catalogue, right the one it is compared with.
type Comparison struct {
	Catalogue  string               `json:"catalogue"`
	With       string               `json:"with"`
	Volcanoes  []string             `json:"volcanoes"`
	Start      time.Time            `json:"start"`
	End        time.Time            `json:"end"`
	ToleranceS float64              `json:"tolerance_s"`
	Counts     CompareCounts        `json:"counts"`
	Types      Confusion            `json:"types"`
	Picks      map[string]PickStats `json:"picks"` // per phase
	Matches    []Match              `json:"matches"`
	OnlyLeft   []string             `json:"only_left"`
	OnlyRight  []string             `json:"only_right"`
}

// CompareCounts counts each side's events, those matched, and those found on one side only.
type CompareCounts struct {
	Left      int `json:"left"`
	Right     int `json:"right"`
	Both      int `json:"both"`
	OnlyLeft  int `json:"only_left"`
	OnlyRight int `json:"only_right"`
}

// Confusion is the matched events' types: rows the catalogue's, columns the other's.
type Confusion struct {
	Labels  []string `json:"labels"`
	Matrix  [][]int  `json:"matrix"`
	Rows    string   `json:"rows"`
	Columns string   `json:"columns"`
}

// PickStats are the differences, left minus right, of the matched events' picks of one phase on the same station.
type PickStats struct {
	Count      int     `json:"count"`
	MedianS    float64 `json:"median_s"`
	MedianAbsS float64 `json:"median_abs_s"`
	P90AbsS    float64 `json:"p90_abs_s"`
}

// Match is a pair of events taken to be the same.
type Match struct {
	Left      string  `json:"left"`
	Right     string  `json:"right"`
	DtS       float64 `json:"dt_s"`
	LeftType  string  `json:"left_type"`
	RightType string  `json:"right_type"`
}

// side is an event as the comparison needs it.
type side struct {
	id, typ  string
	at       time.Time // the preferred origin's time, else the event's
	stations map[string]bool
	picks    map[[2]string]time.Time // by station and phase
}

// stationOf is NET_STA of an FDSN source identifier.
func stationOf(sid string) string {
	parts := strings.SplitN(strings.TrimPrefix(sid, "FDSN:"), "_", 3)
	if len(parts) < 2 {
		return sid
	}
	return parts[0] + "_" + parts[1]
}

func sides(evs []Event) []side {
	out := make([]side, len(evs))
	for i, e := range evs {
		s := side{id: e.ID, typ: e.Type, at: e.Time, stations: map[string]bool{}, picks: map[[2]string]time.Time{}}
		if e.Origin != nil {
			s.at = e.Origin.Time
		}
		for _, p := range e.Picks {
			st := stationOf(p.SID)
			s.stations[st] = true
			k := [2]string{st, p.Phase}
			if _, ok := s.picks[k]; !ok {
				s.picks[k] = p.Time
			}
		}
		out[i] = s
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].at.Before(out[j].at) })
	return out
}

func shareStation(a, b side) bool {
	for st := range a.stations {
		if b.stations[st] {
			return true
		}
	}
	return false
}

// matchEvents pairs events whose times are within tol and that share a station, nearest pairs first.
func matchEvents(left, right []side, tol time.Duration) [][2]int {
	type cand struct {
		i, j int
		d    time.Duration
	}
	var cands []cand
	lo := 0
	for i, l := range left {
		for lo < len(right) && right[lo].at.Before(l.at.Add(-tol)) {
			lo++
		}
		for j := lo; j < len(right) && !right[j].at.After(l.at.Add(tol)); j++ {
			if shareStation(l, right[j]) {
				d := l.at.Sub(right[j].at)
				cands = append(cands, cand{i, j, max(d, -d)})
			}
		}
	}
	sort.SliceStable(cands, func(a, b int) bool { return cands[a].d < cands[b].d })
	usedL, usedR := map[int]bool{}, map[int]bool{}
	var out [][2]int
	for _, c := range cands {
		if usedL[c.i] || usedR[c.j] {
			continue
		}
		usedL[c.i], usedR[c.j] = true, true
		out = append(out, [2]int{c.i, c.j})
	}
	sort.Slice(out, func(a, b int) bool { return out[a][0] < out[b][0] })
	return out
}

func median(xs []float64) float64 {
	n := len(xs)
	if n%2 == 1 {
		return xs[n/2]
	}
	return (xs[n/2-1] + xs[n/2]) / 2
}

func pickStats(diffs []float64) PickStats {
	s := PickStats{Count: len(diffs)}
	if len(diffs) == 0 {
		return s
	}
	abs := make([]float64, len(diffs))
	for i, d := range diffs {
		abs[i] = math.Abs(d)
	}
	slices.Sort(diffs)
	slices.Sort(abs)
	s.MedianS, s.MedianAbsS = median(diffs), median(abs)
	s.P90AbsS = abs[int(math.Ceil(0.9*float64(len(abs))))-1]
	return s
}

// compare matches left against right; order is the type vocabulary's display order.
func compare(leftEvs, rightEvs []Event, tol time.Duration, order []string) Comparison {
	left, right := sides(leftEvs), sides(rightEvs)
	pairs := matchEvents(left, right, tol)
	c := Comparison{Picks: map[string]PickStats{}, Matches: []Match{}, OnlyLeft: []string{}, OnlyRight: []string{}}
	c.Counts = CompareCounts{Left: len(left), Right: len(right), Both: len(pairs), OnlyLeft: len(left) - len(pairs),
		OnlyRight: len(right) - len(pairs)}
	usedL, usedR := map[int]bool{}, map[int]bool{}
	seen := map[string]bool{}
	diffs := map[string][]float64{}
	for _, p := range pairs {
		l, r := left[p[0]], right[p[1]]
		usedL[p[0]], usedR[p[1]] = true, true
		seen[l.typ], seen[r.typ] = true, true
		c.Matches = append(c.Matches, Match{Left: l.id, Right: r.id, DtS: l.at.Sub(r.at).Seconds(), LeftType: l.typ, RightType: r.typ})
		for k, lt := range l.picks {
			if rt, ok := r.picks[k]; ok {
				diffs[k[1]] = append(diffs[k[1]], lt.Sub(rt).Seconds())
			}
		}
	}
	for i, l := range left {
		if !usedL[i] {
			c.OnlyLeft = append(c.OnlyLeft, l.id)
		}
	}
	for j, r := range right {
		if !usedR[j] {
			c.OnlyRight = append(c.OnlyRight, r.id)
		}
	}
	for phase, ds := range diffs {
		c.Picks[phase] = pickStats(ds)
	}
	labels := []string{}
	for _, t := range order {
		if seen[t] {
			labels = append(labels, t)
			delete(seen, t)
		}
	}
	rest := make([]string, 0, len(seen))
	for t := range seen {
		rest = append(rest, t)
	}
	slices.Sort(rest)
	labels = append(labels, rest...)
	at := map[string]int{}
	for i, t := range labels {
		at[t] = i
	}
	m := make([][]int, len(labels))
	for i := range m {
		m[i] = make([]int, len(labels))
	}
	for _, x := range c.Matches {
		m[at[x.LeftType]][at[x.RightType]]++
	}
	c.Types = Confusion{Labels: labels, Matrix: m}
	return c
}

func (a *API) compare(w http.ResponseWriter, r *http.Request) {
	t, ok := a.Auth.Require(w, r, anyToken)
	if !ok {
		return
	}
	q := r.URL.Query()
	left, _, err := a.permit(r.Context(), t, r.PathValue("id"), permCatalogueGet)
	if err != nil {
		fail(w, err)
		return
	}
	right, _, err := a.permit(r.Context(), t, q.Get("with"), permCatalogueGet)
	if err != nil {
		fail(w, err)
		return
	}
	end, err := timeParam(q.Get("end"), time.Now().UTC())
	if err != nil {
		fail(w, err)
		return
	}
	start, err := timeParam(q.Get("start"), end.AddDate(0, 0, -7))
	if err != nil {
		fail(w, err)
		return
	}
	if !start.Before(end) {
		fail(w, invalid("start must be before end"))
		return
	}
	tol := 2.0
	if s := q.Get("tolerance_s"); s != "" {
		if tol, err = strconv.ParseFloat(s, 64); err != nil || !(tol > 0 && tol <= 60) {
			fail(w, invalid("tolerance_s must be above 0 and at most 60"))
			return
		}
	}
	var volcanoes []string
	if v := q.Get("volcano"); v != "" {
		if _, err := a.volcano(v); err != nil {
			fail(w, err)
			return
		}
		volcanoes = []string{v}
	} else {
		for _, v := range a.cfg().Volcanoes {
			if left.hasVolcano(v.ID) {
				volcanoes = append(volcanoes, v.ID)
			}
		}
	}
	f := CopyFilter{Start: start, End: end}
	lev, err := a.Store.Selection(r.Context(), left.ID, volcanoes, f, maxCompare)
	if err != nil {
		fail(w, err)
		return
	}
	rev, err := a.Store.Selection(r.Context(), right.ID, volcanoes, f, maxCompare)
	if err != nil {
		fail(w, err)
		return
	}
	types, err := a.Store.Types(r.Context())
	if err != nil {
		fail(w, err)
		return
	}
	order := make([]string, len(types))
	for i, ty := range types {
		order[i] = ty.Code
	}
	c := compare(lev, rev, time.Duration(tol*float64(time.Second)), order)
	c.Catalogue, c.With, c.Volcanoes, c.Start, c.End, c.ToleranceS = left.ID, right.ID, volcanoes, start, end, tol
	c.Types.Rows, c.Types.Columns = left.ID+" type", right.ID+" type"
	writeJSON(w, http.StatusOK, c)
}
