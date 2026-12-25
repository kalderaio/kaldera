package events

import (
	"context"
	"math"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5"
)

// An analyst's focal mechanism: the best double couple fitting the P first motions, found in the console from the
// preferred origin's takeoff angles. It is kept with the event like the analyst's magnitudes, and does not change
// the event's version.

// NodalPlane is a fault plane in degrees: strike 0 to 360, dip 0 to 90, rake -180 to 180.
type NodalPlane struct {
	Strike float64 `json:"strike"`
	Dip    float64 `json:"dip"`
	Rake   float64 `json:"rake"`
}

// Axis is a principal axis as trend and plunge, in degrees.
type Axis struct {
	Trend  float64 `json:"trend"`
	Plunge float64 `json:"plunge"`
}

// FocalMechanism is the mechanism as saved. Author, CreatedAt and EvaluationMode are set by the service.
type FocalMechanism struct {
	NodalPlane1              NodalPlane `json:"nodal_plane_1"`
	NodalPlane2              NodalPlane `json:"nodal_plane_2"`
	PreferredPlane           int        `json:"preferred_plane"` // 1 or 2; 0 when neither is known to be the fault
	PAxis                    *Axis      `json:"p_axis"`
	TAxis                    *Axis      `json:"t_axis"`
	StationPolarityCount     int        `json:"station_polarity_count"`
	Misfit                   float64    `json:"misfit"` // weighted share of polarities it gets wrong, 0 to 1
	StationDistributionRatio *float64   `json:"station_distribution_ratio"`
	AzimuthalGapDeg          *float64   `json:"azimuthal_gap_deg"`
	PlaneUncertaintyDeg      *float64   `json:"plane_uncertainty_deg"`
	Quality                  string     `json:"quality"` // A to D, or empty
	Method                   string     `json:"method"`
	OriginMethod             string     `json:"origin_method"` // the origin its takeoff angles came from
	EvaluationMode           string     `json:"evaluation_mode"`
	Author                   string     `json:"author"`
	CreatedAt                time.Time  `json:"created_at"`
}

// MechanismReview is what the console sends for the event as it was at BasedOnVersion; a null mechanism clears it.
type MechanismReview struct {
	BasedOnVersion int             `json:"based_on_version"`
	Mechanism      *FocalMechanism `json:"mechanism"`
}

func (p NodalPlane) check() bool {
	return p.Strike >= 0 && p.Strike <= 360 && p.Dip >= 0 && p.Dip <= 90 && p.Rake >= -180 && p.Rake <= 180
}

func (a *Axis) check() bool {
	return a == nil || (a.Trend >= 0 && a.Trend <= 360 && a.Plunge >= 0 && a.Plunge <= 90)
}

func between(v *float64, lo, hi float64) bool {
	return v == nil || (!math.IsNaN(*v) && *v >= lo && *v <= hi)
}

func (m *MechanismReview) check() error {
	f := m.Mechanism
	if f == nil {
		return nil
	}
	if !f.NodalPlane1.check() || !f.NodalPlane2.check() {
		return invalid("nodal planes: strike 0 to 360, dip 0 to 90 and rake -180 to 180 degrees")
	}
	if f.PreferredPlane < 0 || f.PreferredPlane > 2 {
		return invalid("preferred_plane must be 0, 1 or 2")
	}
	if !f.PAxis.check() || !f.TAxis.check() {
		return invalid("axes: trend 0 to 360 and plunge 0 to 90 degrees")
	}
	if f.StationPolarityCount < 3 || f.StationPolarityCount > maxPicks {
		return invalid("station_polarity_count must be 3 to %d", maxPicks)
	}
	if math.IsNaN(f.Misfit) || f.Misfit < 0 || f.Misfit > 1 || !between(f.StationDistributionRatio, 0, 1) ||
		!between(f.AzimuthalGapDeg, 0, 360) || !between(f.PlaneUncertaintyDeg, 0, 180) {
		return invalid("misfit and station_distribution_ratio must be 0 to 1, the gap 0 to 360 and the uncertainty 0 to 180 degrees")
	}
	switch f.Quality {
	case "", "A", "B", "C", "D":
	default:
		return invalid("quality must be A, B, C or D")
	}
	if f.Method == "" || len(f.Method) > 64 || len(f.OriginMethod) > 64 {
		return invalid("a method (at most 64 characters) is required")
	}
	return nil
}

// ReviewMechanism replaces the analyst's focal mechanism for the event as it was at m.BasedOnVersion. allow decides
// from the current event whether the caller may.
func (s *Store) ReviewMechanism(ctx context.Context, id string, m MechanismReview, actor string, allow func(cur Event) error) (Event, error) {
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
		if f := m.Mechanism; f != nil {
			f.EvaluationMode, f.Author, f.CreatedAt = "manual", actor, time.Now().UTC().Truncate(time.Millisecond)
		}
		if _, err := tx.Exec(ctx, `UPDATE events SET focal_mechanism = $2 WHERE id = $1`, id, m.Mechanism); err != nil {
			return err
		}
		out, err = record(ctx, tx, id, actor, "measure")
		return err
	})
	return out, err
}

func (a *API) reviewMechanism(w http.ResponseWriter, r *http.Request) {
	t, ok := a.Auth.Require(w, r, anyToken)
	if !ok {
		return
	}
	cur, _, rs, err := a.eventIn(r.Context(), t, r.PathValue("id"), permEventUpdate, permEventReview)
	if err != nil {
		fail(w, err)
		return
	}
	var m MechanismReview
	if err := decode(r, &m); err != nil {
		fail(w, err)
		return
	}
	if err := m.check(); err != nil {
		fail(w, err)
		return
	}
	e, err := a.Store.ReviewMechanism(r.Context(), cur.ID, m, t.Subject, func(cur Event) error {
		return statusAllowed(rs[permEventReview], rs[permEventUpdate], &cur, cur.EvaluationStatus, cur.EvaluationMode)
	})
	if err != nil {
		fail(w, err)
		return
	}
	a.Hub.Wake()
	writeJSON(w, http.StatusOK, e)
}
