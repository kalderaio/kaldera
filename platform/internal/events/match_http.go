package events

import (
	"math"
	"net/http"
	"slices"
	"strconv"
	"time"
)

// Matching is the body of GET /v1/catalogues/{id}/match: the catalogue's events (left) paired with another's
// (right) by origin time, epicentral distance and magnitude, for drawing on a time axis and a map.
type Matching struct {
	Catalogue string         `json:"catalogue"`
	With      string         `json:"with"`
	Volcano   string         `json:"volcano"`
	Start     time.Time      `json:"start"`
	End       time.Time      `json:"end"`
	Match     MatchTolerance `json:"match"`
	Counts    CompareCounts  `json:"counts"`
	Left      []EventPoint   `json:"left"`
	Right     []EventPoint   `json:"right"`
	Pairs     []MatchPair    `json:"pairs"`
	Summary   MatchSummary   `json:"summary"`
}

// MatchSummary describes the pairs' differences: medians of the time, distance and magnitude differences.
type MatchSummary struct {
	MedianDtS        *float64 `json:"median_dt_s"`
	MedianDistanceKm *float64 `json:"median_distance_km"`
	MedianDMag       *float64 `json:"median_dmag"`
}

func medianOf(xs []float64) *float64 {
	if len(xs) == 0 {
		return nil
	}
	slices.Sort(xs)
	m := math.Round(median(xs)*1000) / 1000
	return &m
}

func summarise(pairs []MatchPair) MatchSummary {
	var dt, dd, dm []float64
	for _, p := range pairs {
		dt = append(dt, p.DtS)
		if p.DistanceKm != nil {
			dd = append(dd, *p.DistanceKm)
		}
		if p.DMag != nil {
			dm = append(dm, *p.DMag)
		}
	}
	return MatchSummary{MedianDtS: medianOf(dt), MedianDistanceKm: medianOf(dd), MedianDMag: medianOf(dm)}
}

func floatParam(s string, def float64) (float64, error) {
	if s == "" {
		return def, nil
	}
	return strconv.ParseFloat(s, 64)
}

func (a *API) matchCatalogues(w http.ResponseWriter, r *http.Request) {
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
	withID := q.Get("with")
	if withID == "" {
		withID = Main
	}
	right, _, err := a.permit(r.Context(), t, withID, permCatalogueGet)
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
	if !start.Before(end) || end.Sub(start) > 366*24*time.Hour {
		fail(w, invalid("start must be before end, at most a year apart"))
		return
	}
	tol := left.tolerance()
	var e1, e2, e3 error
	tol.TimeS, e1 = floatParam(q.Get("time_s"), tol.TimeS)
	tol.DistanceKm, e2 = floatParam(q.Get("distance_km"), tol.DistanceKm)
	tol.Magnitude, e3 = floatParam(q.Get("magnitude"), tol.Magnitude)
	if e1 != nil || e2 != nil || e3 != nil {
		fail(w, invalid("time_s, distance_km and magnitude must be numbers"))
		return
	}
	if err := tol.check(); err != nil {
		fail(w, err)
		return
	}
	f := CopyFilter{Start: start, End: end}
	lev, err := a.Store.Selection(r.Context(), left.ID, []string{v.ID}, f, maxCompare)
	if err != nil {
		fail(w, err)
		return
	}
	rev, err := a.Store.Selection(r.Context(), right.ID, []string{v.ID}, f, maxCompare)
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, matching(left.ID, right.ID, v, start, end, tol, lev, rev))
}

func matching(left, right string, v Volcano, start, end time.Time, tol MatchTolerance, lev, rev []Event) Matching {
	m := Matching{Catalogue: left, With: right, Volcano: v.ID, Start: start, End: end, Match: tol,
		Left: make([]EventPoint, len(lev)), Right: make([]EventPoint, len(rev)), Pairs: []MatchPair{}}
	lp, rp := make([]point, len(lev)), make([]point, len(rev))
	for i, e := range lev {
		m.Left[i], lp[i] = eventPoint(e), pointOf(e)
	}
	for i, e := range rev {
		m.Right[i], rp[i] = eventPoint(e), pointOf(e)
	}
	if pairs := matchPoints(lp, rp, tol, summitTravel(v)); pairs != nil {
		m.Pairs = pairs
	}
	n := len(m.Pairs)
	m.Counts = CompareCounts{Left: len(lev), Right: len(rev), Both: n, OnlyLeft: len(lev) - n, OnlyRight: len(rev) - n}
	m.Summary = summarise(m.Pairs)
	return m
}
