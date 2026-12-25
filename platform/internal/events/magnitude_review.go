package events

import (
	"context"
	"math"
	"net/http"
	"slices"
	"strings"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// An analyst's magnitude: Wood-Anderson amplitudes and coda ends picked in the console, the station magnitudes
// from them (some left out) and the event magnitudes. They sit beside the magnitude application's values like a
// manual origin beside the locator's: kept when it measures again, and preferred. They are tied to the origin they
// were measured on; when the preferred origin changes, they stay with the old one until the analyst measures again.

// MagnitudeReview is what the console sends for the event as it was at BasedOnVersion. Empty lists clear the
// analyst's values.
type MagnitudeReview struct {
	BasedOnVersion int              `json:"based_on_version"`
	OriginID       string           `json:"origin_id"` // the origin measured on; empty for an event without one
	Amplitudes     []Amplitude      `json:"amplitudes"`
	Magnitudes     []MagnitudeEntry `json:"magnitudes"`
	Preferred      string           `json:"preferred"` // a type among magnitudes; empty for the volcano's order
}

// Energy for an analyst's preferred magnitude, by the relation the magnitude application uses.
const methodEnergy = "GR-1956"

func energyJoules(m float64) float64 { return math.Pow(10, 11.8+1.5*m) * 1e-7 }

var reviewAmplitudeTypes = map[string]bool{"AML": true, "END": true}

func (m *MagnitudeReview) check() error {
	if len(m.Amplitudes) > maxPicks {
		return invalid("too many amplitudes")
	}
	seen := map[string]bool{}
	for i := range m.Amplitudes {
		a := &m.Amplitudes[i]
		if !strings.HasPrefix(a.SID, "FDSN:") || len(a.SID) > 64 || !reviewAmplitudeTypes[a.Type] || a.Unit == "" || len(a.Unit) > 16 ||
			a.Method == "" || len(a.Method) > 64 || a.End.Before(a.Begin) {
			return invalid("amplitude %d: an FDSN sid, type AML or END, a unit, a method and a begin before end are required", i)
		}
		if math.IsNaN(a.Value) || math.IsInf(a.Value, 0) || a.Value < 0 {
			return invalid("amplitude %d: value must be finite and not negative", i)
		}
		if a.StationMagnitude != nil && !(*a.StationMagnitude >= -3 && *a.StationMagnitude <= 10) {
			return invalid("amplitude %d: station_magnitude must be -3 to 10", i)
		}
		if a.MagnitudeType != "" && !magTypeRe.MatchString(a.MagnitudeType) {
			return invalid("amplitude %d: magnitude_type must be 1 to 8 letters", i)
		}
		if seen[a.SID+"/"+a.Type] {
			return invalid("amplitude %d: %s already has a %s amplitude", i, a.SID, a.Type)
		}
		seen[a.SID+"/"+a.Type] = true
		a.Begin, a.End, a.EvaluationMode = a.Begin.UTC(), a.End.UTC(), "manual"
	}
	if err := (Measurements{Magnitudes: m.Magnitudes}).check(); err != nil {
		return err
	}
	if m.OriginID != "" {
		if _, err := uuid.Parse(m.OriginID); err != nil {
			return invalid("origin_id must be an origin id")
		}
	}
	for i := range m.Magnitudes {
		m.Magnitudes[i].EvaluationMode, m.Magnitudes[i].OriginID = "manual", m.OriginID
	}
	for i := range m.Amplitudes {
		m.Amplitudes[i].OriginID = m.OriginID
	}
	if m.Preferred != "" && !slices.ContainsFunc(m.Magnitudes, func(g MagnitudeEntry) bool { return g.Type == m.Preferred }) {
		return invalid("preferred %q is not one of the magnitudes", m.Preferred)
	}
	return nil
}

func manualOnly(gs []MagnitudeEntry, manual bool) []MagnitudeEntry {
	out := []MagnitudeEntry{}
	for _, g := range gs {
		if (g.EvaluationMode == "manual") == manual {
			out = append(out, g)
		}
	}
	return out
}

// pickFrom is want if present, else the first of gs by order, else the first.
func pickFrom(gs []MagnitudeEntry, want string, order []string) MagnitudeEntry {
	for _, t := range append([]string{want}, order...) {
		for _, g := range gs {
			if t != "" && g.Type == t {
				return g
			}
		}
	}
	return gs[0]
}

// ReviewMagnitude replaces the analyst's amplitudes and magnitudes on one origin for the event as it was at
// m.BasedOnVersion, keeping the magnitude application's and those on other origins. Like measurements, it does not
// change the version. allow decides from the current event whether the caller may.
func (s *Store) ReviewMagnitude(ctx context.Context, id string, m MagnitudeReview, actor string, allow func(cur Event) error) (Event, error) {
	var out Event
	err := s.inTx(ctx, func(tx pgx.Tx) error {
		cur, err := get(ctx, tx, id, true)
		if err != nil {
			return err
		}
		if cur.DeletedAt != nil {
			return ErrNotFound
		}
		if err := allow(cur); err != nil {
			return err
		}
		if cur.Version != m.BasedOnVersion {
			return ErrStale
		}
		if m.OriginID != "" && !slices.ContainsFunc(cur.Origins, func(o Origin) bool { return o.ID == m.OriginID }) {
			return invalid("origin_id %s is not one of the event's origins", m.OriginID)
		}
		if _, err := tx.Exec(ctx, `DELETE FROM amplitudes WHERE event_id = $1 AND evaluation_mode = 'manual'
			AND origin_id IS NOT DISTINCT FROM $2`, id, nullUUID(m.OriginID)); err != nil {
			return err
		}
		if err := insertAmplitudes(ctx, tx, id, m.Amplitudes, actor); err != nil {
			return err
		}
		all := slices.Clone(m.Magnitudes)
		for _, g := range cur.Magnitudes {
			if g.EvaluationMode != "manual" || g.OriginID != m.OriginID {
				all = append(all, g)
			}
		}
		if _, err := tx.Exec(ctx, `UPDATE events SET magnitudes = $2 WHERE id = $1`, id, all); err != nil {
			return err
		}
		if err := preferMagnitude(ctx, tx, id, m.Preferred); err != nil {
			return err
		}
		out, err = record(ctx, tx, id, actor, "measure")
		return err
	})
	return out, err
}

// preferMagnitude sets the event's preferred magnitude from those computed on its preferred origin (or, without
// one, those on no origin): the analyst's first, then want, the current type, and the volcano's order. When that
// origin has none, the previous preferred magnitude stays (magnitude_origin_id says which origin it came from),
// unless it was this origin's and is gone.
func preferMagnitude(ctx context.Context, tx pgx.Tx, id, want string) error {
	var mags []MagnitudeEntry
	var volcano, curType string
	var pref, magOrigin *uuid.UUID
	var curMag *float64
	if err := tx.QueryRow(ctx, `SELECT magnitudes, volcano, magnitude_type, magnitude, preferred_origin_id, magnitude_origin_id
		FROM events WHERE id = $1`, id).Scan(&mags, &volcano, &curType, &curMag, &pref, &magOrigin); err != nil {
		return err
	}
	po := uuidString(pref)
	var on []MagnitudeEntry
	for _, g := range mags {
		if g.OriginID == po {
			on = append(on, g)
		}
	}
	if len(on) == 0 {
		if curMag != nil && uuidString(magOrigin) == po {
			_, err := tx.Exec(ctx, `UPDATE events SET magnitude = NULL, magnitude_type = '', magnitude_method = '', energy_j = NULL,
				energy_method = '', magnitude_origin_id = NULL WHERE id = $1`, id)
			return err
		}
		return nil
	}
	if manual := manualOnly(on, true); len(manual) > 0 {
		on = manual
	}
	if want == "" && uuidString(magOrigin) == po {
		want = curType
	}
	best := pickFrom(on, want, orderOf(volcano))
	e := energyJoules(best.Value)
	_, err := tx.Exec(ctx, `UPDATE events SET magnitude = $2, magnitude_type = $3, magnitude_method = $4, energy_j = $5,
		energy_method = $6, magnitude_origin_id = $7 WHERE id = $1`, id, best.Value, best.Type, best.Method, e, methodEnergy, nullUUID(po))
	return err
}

func insertAmplitudes(ctx context.Context, tx pgx.Tx, id string, as []Amplitude, author string) error {
	for _, a := range as {
		mode := a.EvaluationMode
		if mode != "manual" {
			mode, author = "automatic", ""
		}
		if _, err := tx.Exec(ctx, `INSERT INTO amplitudes (event_id, sid, type, value, unit, begin_at, end_at, period_s, snr, method,
			evaluation_mode, magnitude_type, station_magnitude, excluded, author, origin_id)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)`, id, a.SID, a.Type, a.Value, a.Unit, a.Begin,
			a.End, a.PeriodS, a.SNR, a.Method, mode, a.MagnitudeType, a.StationMagnitude, a.Excluded, author, nullUUID(a.OriginID)); err != nil {
			return err
		}
	}
	return nil
}

func (a *API) reviewMagnitude(w http.ResponseWriter, r *http.Request) {
	t, ok := a.Auth.Require(w, r, anyToken)
	if !ok {
		return
	}
	cur, _, rs, err := a.eventIn(r.Context(), t, r.PathValue("id"), permEventUpdate, permEventReview)
	if err != nil {
		fail(w, err)
		return
	}
	var m MagnitudeReview
	if err := decode(r, &m); err != nil {
		fail(w, err)
		return
	}
	if err := m.check(); err != nil {
		fail(w, err)
		return
	}
	e, err := a.Store.ReviewMagnitude(r.Context(), cur.ID, m, t.Subject, func(cur Event) error {
		return statusAllowed(rs[permEventReview], rs[permEventUpdate], &cur, cur.EvaluationStatus, cur.EvaluationMode)
	})
	if err != nil {
		fail(w, err)
		return
	}
	a.Hub.Wake()
	writeJSON(w, http.StatusOK, e)
}
