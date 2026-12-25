package events

// Moment tensors from waveform inversion, written by the moment-tensor application for an origin of the event. An
// event keeps every one; the newest is preferred unless a reviewer chose one. The analyst's polarity mechanism is
// separate (focal_mechanism).

import (
	"context"
	"encoding/json"
	"errors"
	"math"
	"net/http"
	"slices"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

const permEventMomentTensor = "events.events.momentTensor"

// Tensor is the moment tensor's six independent components in the r (up), t (south), p (east) system.
type Tensor struct {
	Mrr float64 `json:"mrr"`
	Mtt float64 `json:"mtt"`
	Mpp float64 `json:"mpp"`
	Mrt float64 `json:"mrt"`
	Mrp float64 `json:"mrp"`
	Mtp float64 `json:"mtp"`
}

// PrincipalAxis is an eigenvector as trend and plunge in degrees, with its eigenvalue in N·m.
type PrincipalAxis struct {
	Trend  float64 `json:"trend"`
	Plunge float64 `json:"plunge"`
	Length float64 `json:"length"`
}

// MTStation is one station's part in an inversion.
type MTStation struct {
	SID               string  `json:"sid"`
	Components        string  `json:"components"` // a subset of ZRT
	VarianceReduction float64 `json:"variance_reduction"`
	DistanceKm        float64 `json:"distance_km"`
	AzimuthDeg        float64 `json:"azimuth_deg"`
	TimeShiftS        float64 `json:"time_shift_s"`
	Weight            float64 `json:"weight"`
}

// SourceTimeFunction is the source time function the Green's functions were convolved with.
type SourceTimeFunction struct {
	Type      string   `json:"type"` // triangle, box car, trapezoid, unknown
	DurationS float64  `json:"duration_s"`
	RiseTimeS *float64 `json:"rise_time_s,omitempty"`
}

// MTUncertainty is what the inversion estimates of its own uncertainty.
type MTUncertainty struct {
	Mw         *float64  `json:"mw,omitempty"`
	Components []float64 `json:"components,omitempty"` // standard deviations, in tensor order and scale
	DC         *float64  `json:"dc,omitempty"`
}

// MomentTensor is one inversion's result. ID, Author and CreatedAt are set by the service.
type MomentTensor struct {
	ID                  string             `json:"id"`
	OriginID            string             `json:"origin_id"`
	Tensor              Tensor             `json:"tensor"`
	Scale               float64            `json:"scale"` // N·m per unit of the components
	Units               string             `json:"units"`
	ScalarMomentNm      float64            `json:"scalar_moment_nm"`
	Mw                  float64            `json:"mw"`
	DoubleCouple        float64            `json:"double_couple"` // signed fractions, |iso| + |clvd| + dc = 1
	CLVD                float64            `json:"clvd"`
	ISO                 float64            `json:"iso"`
	NodalPlane1         NodalPlane         `json:"nodal_plane_1"`
	NodalPlane2         NodalPlane         `json:"nodal_plane_2"`
	PAxis               *PrincipalAxis     `json:"p_axis"`
	TAxis               *PrincipalAxis     `json:"t_axis"`
	NAxis               *PrincipalAxis     `json:"n_axis"`
	VarianceReduction   float64            `json:"variance_reduction"` // percent
	Misfit              float64            `json:"misfit"`
	Stations            []MTStation        `json:"stations"`
	BandHz              [2]float64         `json:"band_hz"`
	GreensFunctionModel string             `json:"greens_function_model"`
	InversionType       string             `json:"inversion_type"` // full, deviatoric or double_couple
	SourceTimeFunction  SourceTimeFunction `json:"source_time_function"`
	Uncertainty         *MTUncertainty     `json:"uncertainty,omitempty"`
	RunID               string             `json:"run_id"`
	Method              string             `json:"method"`
	EvaluationMode      string             `json:"evaluation_mode"`
	EvaluationStatus    string             `json:"evaluation_status"`
	Author              string             `json:"author"`
	CreatedAt           time.Time          `json:"created_at"`
}

var stfTypes = map[string]bool{"triangle": true, "box car": true, "trapezoid": true, "unknown": true}

func okNum(v float64, lo, hi float64) bool { return !math.IsNaN(v) && v >= lo && v <= hi }

func (a *PrincipalAxis) check() bool {
	return a == nil || (okNum(a.Trend, 0, 360) && okNum(a.Plunge, 0, 90) && !math.IsInf(a.Length, 0) && !math.IsNaN(a.Length))
}

func (m *MomentTensor) check() error {
	if m.OriginID != "" {
		if _, err := uuid.Parse(m.OriginID); err != nil {
			return invalid("origin_id must be an origin id")
		}
	}
	for _, v := range []float64{m.Tensor.Mrr, m.Tensor.Mtt, m.Tensor.Mpp, m.Tensor.Mrt, m.Tensor.Mrp, m.Tensor.Mtp} {
		if math.IsNaN(v) || math.IsInf(v, 0) {
			return invalid("tensor components must be finite")
		}
	}
	if m.Scale == 0 {
		m.Scale = 1
	}
	if m.Units == "" {
		m.Units = "N·m"
	}
	if !(m.Scale > 0 && m.Scale < 1e30) || m.Units != "N·m" {
		return invalid("scale must be positive and units N·m")
	}
	if !okNum(m.ScalarMomentNm, 0, 1e25) || !okNum(m.Mw, -3, 10) {
		return invalid("scalar_moment_nm 0 to 1e25 N·m, mw -3 to 10")
	}
	if !okNum(m.DoubleCouple, 0, 1) || !okNum(m.CLVD, -1, 1) || !okNum(m.ISO, -1, 1) ||
		math.Abs(math.Abs(m.ISO)+math.Abs(m.CLVD)+m.DoubleCouple-1) > 0.02 {
		return invalid("double_couple 0 to 1, clvd and iso -1 to 1, with |iso| + |clvd| + double_couple = 1")
	}
	if !m.NodalPlane1.check() || !m.NodalPlane2.check() {
		return invalid("nodal planes: strike 0 to 360, dip 0 to 90 and rake -180 to 180 degrees")
	}
	if !m.PAxis.check() || !m.TAxis.check() || !m.NAxis.check() {
		return invalid("axes: trend 0 to 360 and plunge 0 to 90 degrees, a finite length")
	}
	if !okNum(m.VarianceReduction, -1e4, 100) || !okNum(m.Misfit, 0, 1e6) {
		return invalid("variance_reduction at most 100 percent, misfit not negative")
	}
	if len(m.Stations) == 0 || len(m.Stations) > maxPicks {
		return invalid("1 to %d stations", maxPicks)
	}
	for i, s := range m.Stations {
		if s.SID == "" || len(s.SID) > 64 || len(s.Components) == 0 || len(s.Components) > 3 || !okNum(s.VarianceReduction, -1e4, 100) ||
			!okNum(s.DistanceKm, 0, 20000) || !okNum(s.AzimuthDeg, 0, 360) || !okNum(s.TimeShiftS, -600, 600) || !okNum(s.Weight, 0, 1e6) {
			return invalid("station %d: sid, components (Z, R, T), variance_reduction at most 100, distance, azimuth 0 to 360, time shift and weight", i)
		}
		for _, c := range s.Components {
			if c != 'Z' && c != 'R' && c != 'T' {
				return invalid("station %d: components are Z, R and T", i)
			}
		}
	}
	if !(m.BandHz[0] > 0 && m.BandHz[1] > m.BandHz[0] && m.BandHz[1] <= 100) {
		return invalid("band_hz is two increasing frequencies up to 100 Hz")
	}
	if !inversionTypes[m.InversionType] {
		return invalid("inversion_type is full, deviatoric or double_couple")
	}
	if m.SourceTimeFunction.Type == "" {
		m.SourceTimeFunction.Type = "unknown"
	}
	if !stfTypes[m.SourceTimeFunction.Type] || !okNum(m.SourceTimeFunction.DurationS, 0, 600) {
		return invalid("source_time_function: type triangle, box car, trapezoid or unknown; duration_s 0 to 600")
	}
	if u := m.Uncertainty; u != nil && len(u.Components) != 0 && len(u.Components) != 6 {
		return invalid("uncertainty components are six standard deviations")
	}
	if m.Method == "" || len(m.Method) > 64 || len(m.GreensFunctionModel) > 128 || len(m.RunID) > 64 {
		return invalid("a method (at most 64 characters) is required; greens_function_model at most 128, run_id 64")
	}
	if m.EvaluationMode == "" {
		m.EvaluationMode = "automatic"
	}
	if !modes[m.EvaluationMode] {
		return invalid("evaluation_mode must be manual or automatic")
	}
	if m.EvaluationStatus == "" {
		m.EvaluationStatus = "preliminary"
	}
	if !statuses[m.EvaluationStatus] {
		return invalid("unknown evaluation_status")
	}
	return nil
}

func momentTensorsFor(ctx context.Context, q querier, ids []string, at map[string]int, evs []Event) error {
	rows, err := q.Query(ctx, `SELECT m.event_id, m.id, m.origin_id, m.document, m.evaluation_mode, m.author, m.created_at,
		COALESCE(m.id = e.preferred_moment_tensor_id, false) FROM moment_tensors m JOIN events e ON e.id = m.event_id
		WHERE m.event_id = ANY($1::uuid[]) ORDER BY m.event_id, (m.id = e.preferred_moment_tensor_id) DESC NULLS LAST, m.created_at DESC`, ids)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var eid, id uuid.UUID
		var oid *uuid.UUID
		var doc []byte
		var mode, author string
		var at0 time.Time
		var preferred bool
		if err := rows.Scan(&eid, &id, &oid, &doc, &mode, &author, &at0, &preferred); err != nil {
			return err
		}
		var m MomentTensor
		if err := json.Unmarshal(doc, &m); err != nil {
			return err
		}
		m.ID, m.OriginID, m.EvaluationMode, m.Author, m.CreatedAt = id.String(), uuidString(oid), mode, author, at0.UTC()
		i := at[eid.String()]
		evs[i].MomentTensors = append(evs[i].MomentTensors, m)
		if preferred {
			mt := m
			evs[i].MomentTensor = &mt
		}
	}
	return rows.Err()
}

// AddMomentTensor stores an inversion's moment tensor; it becomes preferred unless a reviewer chose another. It does
// not change the event's version.
func (s *Store) AddMomentTensor(ctx context.Context, id string, m MomentTensor, actor string) (Event, error) {
	var out Event
	err := s.inTx(ctx, func(tx pgx.Tx) error {
		cur, err := get(ctx, tx, id, true)
		if err != nil {
			return err
		}
		if cur.DeletedAt != nil {
			return ErrNotFound
		}
		if m.OriginID != "" && !slices.ContainsFunc(cur.Origins, func(o Origin) bool { return o.ID == m.OriginID }) {
			return invalid("origin_id %s is not one of the event's origins", m.OriginID)
		}
		mid := uuid.New().String()
		m.ID, m.Author, m.CreatedAt = "", "", time.Time{}
		doc, err := json.Marshal(m)
		if err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `INSERT INTO moment_tensors (id, event_id, origin_id, document, evaluation_mode, author)
			VALUES ($1, $2, $3, $4, $5, $6)`, mid, id, nullUUID(m.OriginID), doc, m.EvaluationMode, actor); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE events SET preferred_moment_tensor_id = $2 WHERE id = $1 AND preferred_moment_tensor_by = ''`,
			id, mid); err != nil {
			return err
		}
		out, err = record(ctx, tx, id, actor, "invert")
		return err
	})
	return out, err
}

// PreferMomentTensor makes one of the event's moment tensors the preferred one (empty: back to the newest).
func (s *Store) PreferMomentTensor(ctx context.Context, id, mtID, actor string) (Event, error) {
	var out Event
	err := s.inTx(ctx, func(tx pgx.Tx) error {
		cur, err := get(ctx, tx, id, true)
		if err != nil {
			return err
		}
		if cur.DeletedAt != nil {
			return ErrNotFound
		}
		if mtID != "" {
			if !slices.ContainsFunc(cur.MomentTensors, func(m MomentTensor) bool { return m.ID == mtID }) {
				return invalid("moment tensor %s is not one of the event's", mtID)
			}
			_, err = tx.Exec(ctx, `UPDATE events SET preferred_moment_tensor_id = $2, preferred_moment_tensor_by = $3 WHERE id = $1`,
				id, mtID, actor)
		} else {
			_, err = tx.Exec(ctx, `UPDATE events SET preferred_moment_tensor_by = '', preferred_moment_tensor_id =
				(SELECT id FROM moment_tensors WHERE event_id = $1 ORDER BY created_at DESC LIMIT 1) WHERE id = $1`, id)
		}
		if err != nil {
			return err
		}
		out, err = record(ctx, tx, id, actor, "prefer")
		return err
	})
	return out, err
}

func (a *API) addMomentTensor(w http.ResponseWriter, r *http.Request) {
	t, ok := a.Auth.Require(w, r, anyToken)
	if !ok {
		return
	}
	if _, _, _, err := a.eventIn(r.Context(), t, r.PathValue("id"), permEventMomentTensor); err != nil {
		fail(w, err)
		return
	}
	var m MomentTensor
	if err := decode(r, &m); err != nil {
		fail(w, err)
		return
	}
	if err := m.check(); err != nil {
		fail(w, err)
		return
	}
	e, err := a.Store.AddMomentTensor(r.Context(), r.PathValue("id"), m, t.Subject)
	if err != nil {
		fail(w, err)
		return
	}
	a.Hub.Wake()
	writeJSON(w, http.StatusOK, e)
}

// preferenceBody is a reviewer's choice among an event's origins or moment tensors.
type preferenceBody struct {
	OriginID       *string `json:"origin_id,omitempty"`
	MomentTensorID *string `json:"moment_tensor_id,omitempty"`
}

func (a *API) prefer(w http.ResponseWriter, r *http.Request, what string) {
	t, ok := a.Auth.Require(w, r, anyToken)
	if !ok {
		return
	}
	if _, _, _, err := a.eventIn(r.Context(), t, r.PathValue("id"), permEventReview); err != nil {
		fail(w, err)
		return
	}
	var p preferenceBody
	if err := decode(r, &p); err != nil {
		fail(w, err)
		return
	}
	var e Event
	var err error
	switch {
	case what == "origin" && p.OriginID != nil && p.MomentTensorID == nil:
		e, err = a.Store.PreferOrigin(r.Context(), r.PathValue("id"), *p.OriginID, t.Subject)
	case what == "moment_tensor" && p.MomentTensorID != nil && p.OriginID == nil:
		e, err = a.Store.PreferMomentTensor(r.Context(), r.PathValue("id"), *p.MomentTensorID, t.Subject)
	default:
		err = invalid("give %s_id (empty for the default)", what)
	}
	if errors.Is(err, ErrPickInUse) {
		writeJSON(w, http.StatusConflict, map[string]string{"error": err.Error()})
		return
	}
	if err != nil {
		fail(w, err)
		return
	}
	a.Hub.Wake()
	writeJSON(w, http.StatusOK, e)
}
