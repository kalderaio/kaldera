package events

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/http"
	"slices"
	"strings"
	"sync/atomic"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// Hypocentres: every origin is kept (each run of the locator adds one). The event names its preferred origin: by
// the rule, the newest manual origin, else the first kind in the volcano's location.preference that the event has
// (the newest of that kind), else the newest; or one a reviewer chose, which stays until a new manual origin or an
// accepted relocation. Only one event's preferred origin may use a pick.

// ScopeLocate lets the locator application write origins, and nothing else.
const ScopeLocate = "events:locate"

// manualPrefix starts the method of an analyst's origin, so it never replaces the locator's of the same method.
const manualPrefix = "manual-"

// Origin is a hypocentre with its quality and arrivals.
type Origin struct {
	ID                 string    `json:"id"`
	Method             string    `json:"method"`
	Time               time.Time `json:"time"`
	Latitude           float64   `json:"latitude"`
	Longitude          float64   `json:"longitude"`
	DepthKm            float64   `json:"depth_km"` // below sea level; negative is above it
	DepthType          string    `json:"depth_type"`
	SemiMajorKm        *float64  `json:"semi_major_km"`
	SemiMinorKm        *float64  `json:"semi_minor_km"`
	AzimuthDeg         *float64  `json:"azimuth_deg"`
	DepthUncertaintyKm *float64  `json:"depth_uncertainty_km"`
	TimeUncertaintyS   *float64  `json:"time_uncertainty_s"`
	RMSS               *float64  `json:"rms_s"`
	AzimuthalGapDeg    *float64  `json:"azimuthal_gap_deg"`
	UsedPhaseCount     int       `json:"used_phase_count"`
	UsedStationCount   int       `json:"used_station_count"`
	MinDistanceKm      *float64  `json:"min_distance_km"`
	EarthModel         string    `json:"earth_model"`
	EvaluationMode     string    `json:"evaluation_mode"`
	EvaluationStatus   string    `json:"evaluation_status"`
	Author             string    `json:"author"`
	CreatedAt          time.Time `json:"created_at"`
	BasedOnVersion     int       `json:"based_on_version"`
	// Options are what an analyst located a manual origin with (the model, a fixed depth, picks' weights).
	Options   json.RawMessage `json:"options,omitempty"`
	Arrivals  []Arrival       `json:"arrivals"`
	Kind      string          `json:"kind"` // manual, relocated, absolute, homogeneous or other
	Preferred bool            `json:"preferred"`
}

// Arrival is one pick's use in an origin.
type Arrival struct {
	PickID     string  `json:"pick_id"`
	SID        string  `json:"sid"`
	Phase      string  `json:"phase"`
	ResidualS  float64 `json:"residual_s"`
	DistanceKm float64 `json:"distance_km"`
	AzimuthDeg float64 `json:"azimuth_deg"`
	Weight     float64 `json:"weight"`

	pick *Pick // the pick it refers to, for an export
}

// Location is what the locator writes.
type Location struct {
	BasedOnVersion int       `json:"based_on_version"`
	Origin         Origin    `json:"origin"`
	Arrivals       []Arrival `json:"arrivals"`
}

func finite(p *float64, lo, hi float64) bool {
	return p == nil || (*p >= lo && *p <= hi && !math.IsNaN(*p))
}

func (l *Location) check() error {
	o := &l.Origin
	if o.Method == "" || len(o.Method) > 64 || len(o.EarthModel) > 128 {
		return invalid("origin: method (and earth_model) must be given, up to 64 characters")
	}
	if !(o.Latitude >= -90 && o.Latitude <= 90 && o.Longitude >= -180 && o.Longitude <= 180 && o.DepthKm >= -10 && o.DepthKm <= 800) {
		return invalid("origin: latitude, longitude or depth_km out of range")
	}
	if o.Time.IsZero() {
		return invalid("origin: time is required")
	}
	if o.DepthType == "" {
		o.DepthType = "from location"
	}
	if o.DepthType != "from location" && o.DepthType != "operator assigned" {
		return invalid("origin: depth_type must be from location or operator assigned")
	}
	if o.EvaluationMode == "" {
		o.EvaluationMode = "automatic"
	}
	if !modes[o.EvaluationMode] {
		return invalid("origin: evaluation_mode must be manual or automatic")
	}
	if (o.EvaluationMode == "manual") != strings.HasPrefix(o.Method, manualPrefix) {
		return invalid("origin: an analyst's (manual) origin, and only one, has a method starting %s", manualPrefix)
	}
	if len(o.Options) > 0 && string(o.Options) != "null" {
		var m map[string]any
		if len(o.Options) > 16<<10 || json.Unmarshal(o.Options, &m) != nil || o.EvaluationMode != "manual" {
			return invalid("origin: options are a JSON object of up to 16 KiB, on a manual origin")
		}
	} else {
		o.Options = nil
	}
	if o.EvaluationStatus == "" {
		o.EvaluationStatus = "preliminary"
	}
	if !statuses[o.EvaluationStatus] {
		return invalid("origin: unknown evaluation_status")
	}
	for _, p := range []*float64{o.SemiMajorKm, o.SemiMinorKm, o.DepthUncertaintyKm, o.MinDistanceKm} {
		if !finite(p, 0, 1000) {
			return invalid("origin: uncertainties and distances must be 0 to 1000 km")
		}
	}
	if !finite(o.AzimuthDeg, 0, 360) || !finite(o.AzimuthalGapDeg, 0, 360) || !finite(o.RMSS, 0, 1000) || !finite(o.TimeUncertaintyS, 0, 1000) {
		return invalid("origin: azimuths 0 to 360, rms and time uncertainty 0 to 1000 s")
	}
	if len(l.Arrivals) > maxPicks {
		return invalid("too many arrivals")
	}
	for i, a := range l.Arrivals {
		if a.PickID != "" {
			if _, err := uuid.Parse(a.PickID); err != nil {
				return invalid("arrival %d: pick_id must be a pick id", i)
			}
		}
		if (a.SID == "" && a.PickID == "") || (a.Phase != "" && !phases[a.Phase]) || (a.Phase == "" && a.PickID == "") || math.IsNaN(a.ResidualS) || math.Abs(a.ResidualS) > 1000 || a.DistanceKm < 0 || a.Weight < 0 {
			return invalid("arrival %d: sid, a phase (P, S), a finite residual and a non-negative distance and weight", i)
		}
	}
	o.Time = o.Time.UTC()
	return nil
}

const originCols = `o.id, o.method, o.time, o.latitude, o.longitude, o.depth_km, o.depth_type, o.semi_major_km,
	o.semi_minor_km, o.azimuth_deg, o.depth_uncertainty_km, o.time_uncertainty_s, o.rms_s, o.azimuthal_gap_deg,
	o.used_phase_count, o.used_station_count, o.min_distance_km, o.earth_model, o.evaluation_mode, o.evaluation_status,
	o.author, o.created_at, o.based_on_version, o.options`

// Kinds of origin, from the evaluation mode and the method's prefix.
var (
	originKinds   = map[string]bool{"manual": true, "relocated": true, "absolute": true, "homogeneous": true}
	defaultPrefer = []string{"manual", "relocated", "absolute", "homogeneous"}
)

const relocatedMethod = `o.method LIKE 'growclust-%' OR o.method LIKE 'hypodd-%' OR o.method LIKE 'tomodd-%'`

// originKind is the kind of origin o as SQL: manual by its mode, then relocated (growclust-, hypodd-, tomodd-),
// absolute (nonlinloc-) or homogeneous (a method naming it) by its method.
const originKind = `CASE WHEN o.evaluation_mode = 'manual' THEN 'manual'
	WHEN ` + relocatedMethod + ` THEN 'relocated'
	WHEN o.method LIKE 'nonlinloc-%' THEN 'absolute' WHEN o.method LIKE '%homogeneous%' THEN 'homogeneous' ELSE 'other' END`

func checkPreference(l *LocationSettings) error {
	if len(l.Preference) == 0 {
		l.Preference = defaultPrefer
		return nil
	}
	seen := map[string]bool{}
	for _, k := range l.Preference {
		if !originKinds[k] || seen[k] {
			return fmt.Errorf("location preference: %q is not a kind of origin (manual, relocated, absolute, homogeneous) or appears twice", k)
		}
		seen[k] = true
	}
	return nil
}

// preference holds each volcano's order of origin kinds as volcano:kind keys, best first: the process's configuration.
var preference atomic.Pointer[[]string]

// magnitudeOrder holds each volcano's magnitude order, for the preferred magnitude.
var magnitudeOrder atomic.Pointer[map[string][]string]

// PreferOrigins sets each volcano's order of origin kinds, and of magnitude types, from the configuration.
func PreferOrigins(c Config) {
	var keys []string
	orders := map[string][]string{}
	for _, v := range c.Volcanoes {
		for _, k := range v.prefer {
			keys = append(keys, v.ID+":"+k)
		}
		orders[v.ID] = v.Magnitude.Order
	}
	preference.Store(&keys)
	magnitudeOrder.Store(&orders)
}

func orderOf(volcano string) []string {
	if m := magnitudeOrder.Load(); m != nil && len((*m)[volcano]) > 0 {
		return (*m)[volcano]
	}
	return []string{"ML", "Md"}
}

// preferOrder is the ORDER BY of an event's origins o (joined with the event e), best first; arg is the placeholder
// of the preference keys.
func preferOrder(arg string) string {
	return `(o.evaluation_mode = 'manual') DESC, array_position(` + arg + `::text[], e.volcano || ':' || (` + originKind +
		`)) ASC NULLS LAST, o.created_at DESC`
}

func preferKeys() []string {
	if p := preference.Load(); p != nil {
		return *p
	}
	return []string{}
}

func scanOrigin(r pgx.Row, eventID *uuid.UUID) (Origin, error) {
	var o Origin
	var id uuid.UUID
	var opts []byte
	dest := []any{&id, &o.Method, &o.Time, &o.Latitude, &o.Longitude, &o.DepthKm, &o.DepthType, &o.SemiMajorKm, &o.SemiMinorKm,
		&o.AzimuthDeg, &o.DepthUncertaintyKm, &o.TimeUncertaintyS, &o.RMSS, &o.AzimuthalGapDeg, &o.UsedPhaseCount,
		&o.UsedStationCount, &o.MinDistanceKm, &o.EarthModel, &o.EvaluationMode, &o.EvaluationStatus, &o.Author, &o.CreatedAt,
		&o.BasedOnVersion, &opts, &o.Kind, &o.Preferred}
	if eventID != nil {
		dest = append([]any{eventID}, dest...)
	}
	err := r.Scan(dest...)
	o.ID, o.Time, o.Arrivals = id.String(), o.Time.UTC(), []Arrival{}
	if len(opts) > 0 && string(opts) != "null" {
		o.Options = opts
	}
	return o, err
}

// originsFor fills each event's origins (with arrivals), the preferred first then newest first, and its preferred
// origin.
func originsFor(ctx context.Context, q querier, evs []Event, at map[string]int) error {
	ids := make([]string, len(evs))
	for i, e := range evs {
		ids[i] = e.ID
		evs[i].Origins = []Origin{}
	}
	rows, err := q.Query(ctx, `SELECT o.event_id, `+originCols+`, (`+originKind+`), COALESCE(o.id = e.preferred_origin_id, false)
		FROM origins o JOIN events e ON e.id = o.event_id
		WHERE o.event_id = ANY($1::uuid[]) ORDER BY o.event_id, (o.id = e.preferred_origin_id) DESC NULLS LAST, o.created_at DESC`, ids)
	if err != nil {
		return err
	}
	for rows.Next() {
		var eid uuid.UUID
		o, err := scanOrigin(rows, &eid)
		if err != nil {
			rows.Close()
			return err
		}
		i := at[eid.String()]
		evs[i].Origins = append(evs[i].Origins, o)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}
	byOrigin := map[string]*Origin{}
	for i := range evs {
		for j := range evs[i].Origins {
			byOrigin[evs[i].Origins[j].ID] = &evs[i].Origins[j]
		}
	}
	if err := arrivalsFor(ctx, q, byOrigin); err != nil {
		return err
	}
	for i := range evs {
		if len(evs[i].Origins) > 0 && evs[i].Origins[0].Preferred {
			o := evs[i].Origins[0]
			evs[i].Origin = &o
		}
	}
	return nil
}

func arrivalsFor(ctx context.Context, q querier, byOrigin map[string]*Origin) error {
	if len(byOrigin) == 0 {
		return nil
	}
	oids := make([]string, 0, len(byOrigin))
	for id := range byOrigin {
		oids = append(oids, id)
	}
	rows, err := q.Query(ctx, `SELECT a.origin_id, a.phase, a.residual_s, a.distance_km, a.azimuth_deg, a.weight, `+pickCols+`
		FROM origin_arrivals a JOIN pick_records r ON r.id = a.pick_id
		WHERE a.origin_id = ANY($1::uuid[]) ORDER BY a.distance_km, r.sid, a.phase`, oids)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var oid uuid.UUID
		var a Arrival
		p, err := scanPick(rows, &oid, &a.Phase, &a.ResidualS, &a.DistanceKm, &a.AzimuthDeg, &a.Weight)
		if err != nil {
			return err
		}
		a.PickID, a.SID, a.pick = p.ID, p.SID, &p
		o := byOrigin[oid.String()]
		o.Arrivals = append(o.Arrivals, a)
	}
	return rows.Err()
}

// Locate adds an origin for the event as it was at l.BasedOnVersion; earlier origins stay. Like measurements, it does
// not change the event's version. A manual origin becomes preferred (an error when another event's preferred origin
// uses one of its picks); otherwise the rule decides, unless a reviewer chose one and override is false.
func (s *Store) Locate(ctx context.Context, id string, l Location, actor string, override bool) (Event, error) {
	var out Event
	err := s.inTx(ctx, func(tx pgx.Tx) error {
		cur, err := get(ctx, tx, id, true)
		if err != nil {
			return err
		}
		if cur.DeletedAt != nil {
			return ErrNotFound
		}
		if cur.Version != l.BasedOnVersion {
			return ErrStale
		}
		oid, err := insertOrigin(ctx, tx, id, l.Origin, l.Arrivals, cur.Picks, actor, l.BasedOnVersion)
		if err != nil {
			return err
		}
		switch {
		case l.Origin.EvaluationMode == "manual":
			err = choosePreferred(ctx, tx, id, oid, "", false)
		default:
			err = choosePreferred(ctx, tx, id, "", "", !override)
		}
		if err != nil {
			return err
		}
		out, err = record(ctx, tx, id, actor, "locate")
		return err
	})
	return out, err
}

// insertOrigin stores an origin of the event with its arrivals, each referring to one of the event's picks (by
// pick_id, else by stream and phase). It returns the origin's id.
func insertOrigin(ctx context.Context, tx pgx.Tx, eventID string, o Origin, arrivals []Arrival, picks []Pick, author string, basedOn int) (string, error) {
	byID := map[string]Pick{}
	byKey := map[string]Pick{}
	for _, p := range picks {
		byID[p.ID] = p
		byKey[p.SID+"/"+p.Phase] = p
	}
	type resolved struct {
		Arrival
		pickID string
	}
	var rs []resolved
	seen := map[string]bool{}
	for i, a := range arrivals {
		p, ok := byID[a.PickID]
		if !ok && a.PickID == "" {
			p, ok = byKey[a.SID+"/"+a.Phase]
		}
		if !ok {
			return "", invalid("arrival %d: no pick of the event for %s %s", i, a.SID, a.Phase)
		}
		if seen[p.ID] {
			continue
		}
		seen[p.ID] = true
		if a.Phase == "" {
			a.Phase = p.Phase
		}
		rs = append(rs, resolved{a, p.ID})
	}
	var opts any
	if len(o.Options) > 0 {
		opts = []byte(o.Options)
	}
	if o.Author != "" && author == "" {
		author = o.Author
	}
	oid := uuid.New().String()
	if _, err := tx.Exec(ctx, `INSERT INTO origins (id, event_id, method, time, latitude, longitude, depth_km, depth_type,
		semi_major_km, semi_minor_km, azimuth_deg, depth_uncertainty_km, time_uncertainty_s, rms_s, azimuthal_gap_deg,
		used_phase_count, used_station_count, min_distance_km, earth_model, evaluation_mode, evaluation_status, author,
		based_on_version, options) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19,
		$20, $21, $22, $23, $24)`, oid, eventID, o.Method, o.Time, o.Latitude, o.Longitude, o.DepthKm, o.DepthType, o.SemiMajorKm,
		o.SemiMinorKm, o.AzimuthDeg, o.DepthUncertaintyKm, o.TimeUncertaintyS, o.RMSS, o.AzimuthalGapDeg, o.UsedPhaseCount,
		o.UsedStationCount, o.MinDistanceKm, o.EarthModel, o.EvaluationMode, o.EvaluationStatus, author, basedOn,
		opts); err != nil {
		return "", err
	}
	for _, a := range rs {
		if _, err := tx.Exec(ctx, `INSERT INTO origin_arrivals (origin_id, pick_id, phase, residual_s, distance_km, azimuth_deg, weight)
			VALUES ($1, $2, $3, $4, $5, $6, $7)`, oid, a.pickID, a.Phase, a.ResidualS, a.DistanceKm, a.AzimuthDeg, a.Weight); err != nil {
			return "", err
		}
	}
	return oid, nil
}

// pickConflict names a live event other than eventID whose preferred origin uses a pick of origin oid, or "".
func pickConflict(ctx context.Context, tx pgx.Tx, eventID, oid string) (string, error) {
	var other string
	err := tx.QueryRow(ctx, `SELECT r.used_by::text FROM origin_arrivals a JOIN pick_records r ON r.id = a.pick_id
		JOIN events oe ON oe.id = r.used_by
		WHERE a.origin_id = $2 AND r.used_by <> $1 AND oe.deleted_at IS NULL AND oe.evaluation_status <> 'rejected' LIMIT 1`,
		eventID, oid).Scan(&other)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", nil
	}
	return other, err
}

// choosePreferred sets the event's preferred origin: want when given (by naming who chose it; empty for the rule),
// else, keeping a reviewer's earlier choice when keep is set and it is still usable, the first origin by the rule
// whose picks no other event's preferred origin uses. The event's picks used by the preferred origin are claimed,
// and the preferred magnitude follows.
func choosePreferred(ctx context.Context, tx pgx.Tx, id, want, by string, keep bool) error {
	var cur *uuid.UUID
	var curBy string
	if err := tx.QueryRow(ctx, `SELECT preferred_origin_id, preferred_origin_by FROM events WHERE id = $1`, id).Scan(&cur, &curBy); err != nil {
		return err
	}
	target := want
	if target != "" {
		other, err := pickConflict(ctx, tx, id, target)
		if err != nil {
			return err
		}
		if other != "" {
			return fmt.Errorf("%w (event %s)", ErrPickInUse, other)
		}
	} else {
		by = ""
		if keep && curBy != "" && cur != nil {
			other, err := pickConflict(ctx, tx, id, cur.String())
			if err != nil {
				return err
			}
			if other == "" {
				target, by = cur.String(), curBy
			}
		}
		if target == "" {
			rows, err := tx.Query(ctx, `SELECT o.id::text FROM origins o JOIN events e ON e.id = o.event_id WHERE o.event_id = $1
				ORDER BY `+preferOrder("$2"), id, preferKeys())
			if err != nil {
				return err
			}
			cands, err := pgx.CollectRows(rows, pgx.RowTo[string])
			if err != nil {
				return err
			}
			for _, c := range cands {
				other, err := pickConflict(ctx, tx, id, c)
				if err != nil {
					return err
				}
				if other == "" {
					target = c
					break
				}
			}
		}
	}
	var pref any
	if target != "" {
		pref = target
	}
	if _, err := tx.Exec(ctx, `UPDATE events SET preferred_origin_id = $2, preferred_origin_by = $3 WHERE id = $1`, id, pref, by); err != nil {
		return err
	}
	if err := claimPicks(ctx, tx, id, target); err != nil {
		return err
	}
	return preferMagnitude(ctx, tx, id, "")
}

// claimPicks marks the picks the event's preferred origin oid uses ("" none) as used by it.
func claimPicks(ctx context.Context, tx pgx.Tx, id, oid string) error {
	if _, err := tx.Exec(ctx, `UPDATE pick_records SET used_by = NULL WHERE used_by = $1`, id); err != nil {
		return err
	}
	if oid == "" {
		return nil
	}
	_, err := tx.Exec(ctx, `UPDATE pick_records r SET used_by = $1 FROM origin_arrivals a
		WHERE a.origin_id = $2 AND r.id = a.pick_id AND r.used_by IS NULL`, id, oid)
	return err
}

// PreferOrigin makes one of the event's origins the preferred one (empty: back to the rule). Like a location, it does
// not change the version.
func (s *Store) PreferOrigin(ctx context.Context, id, originID, actor string) (Event, error) {
	var out Event
	err := s.inTx(ctx, func(tx pgx.Tx) error {
		cur, err := get(ctx, tx, id, true)
		if err != nil {
			return err
		}
		if cur.DeletedAt != nil {
			return ErrNotFound
		}
		by := ""
		if originID != "" {
			if !slices.ContainsFunc(cur.Origins, func(o Origin) bool { return o.ID == originID }) {
				return invalid("origin %s is not one of the event's", originID)
			}
			by = actor
		}
		if err := choosePreferred(ctx, tx, id, originID, by, false); err != nil {
			return err
		}
		out, err = record(ctx, tx, id, actor, "prefer")
		return err
	})
	return out, err
}

// Hypocenter is one row of GET /v1/hypocenters: what a map or a cross-section draws.
type Hypocenter struct {
	ID                 string    `json:"id"`
	Time               time.Time `json:"time"`
	Type               string    `json:"type"`
	Latitude           float64   `json:"latitude"`
	Longitude          float64   `json:"longitude"`
	DepthKm            float64   `json:"depth_km"`
	Magnitude          *float64  `json:"magnitude"`
	RMSS               *float64  `json:"rms_s"`
	SemiMajorKm        *float64  `json:"semi_major_km"`
	DepthUncertaintyKm *float64  `json:"depth_uncertainty_km"`
	Method             string    `json:"method"`
	EarthModel         string    `json:"earth_model"`
	EvaluationMode     string    `json:"evaluation_mode"`
	CreatedAt          time.Time `json:"created_at"` // when the origin was computed (a relocation's run)
	Preferred          bool      `json:"preferred"`
}

// Hypocenters lists the origins of a volcano's events in [start, end), oldest first: the preferred one of each
// event, or with all every origin, or with kind the preferred one of that kind of
// the events that have one.
func (s *Store) Hypocenters(ctx context.Context, catalogue, volcano string, start, end time.Time, types, statuses []string, kind string, all bool) ([]Hypocenter, error) {
	where := `e.volcano = $1 AND e.time >= $2 AND e.time < $3 AND e.deleted_at IS NULL AND e.evaluation_status <> 'rejected'
		AND e.catalogue = $5`
	args := []any{volcano, start, end, preferKeys(), catalogue}
	if len(types) > 0 {
		args = append(args, types)
		where += fmt.Sprintf(` AND e.type = ANY($%d)`, len(args))
	}
	if len(statuses) > 0 {
		args = append(args, statuses)
		where += fmt.Sprintf(` AND e.evaluation_status = ANY($%d)`, len(args))
	}
	// Each origin ranked within its event: rank 1 is the preferred one.
	sql := `SELECT e.id, e.time, e.type, o.latitude, o.longitude, o.depth_km, e.magnitude, o.rms_s, o.semi_major_km,
		o.depth_uncertainty_km, o.method, o.earth_model, o.evaluation_mode, o.created_at, (` + originKind + `) AS kind,
		row_number() OVER (PARTITION BY e.id ORDER BY (o.id = e.preferred_origin_id) DESC NULLS LAST, ` + preferOrder("$4") + `) AS rank,
		row_number() OVER (PARTITION BY e.id, (` + originKind + `) ORDER BY (o.id = e.preferred_origin_id) DESC NULLS LAST, ` + preferOrder("$4") + `) AS kind_rank
		FROM events e JOIN origins o ON o.event_id = e.id WHERE ` + where
	outer := `rank = 1`
	switch {
	case all:
		outer = `true`
	case kind != "":
		args = append(args, kind)
		outer = fmt.Sprintf(`kind = $%d AND kind_rank = 1`, len(args))
	}
	rows, err := s.db.Query(ctx, `SELECT id, time, type, latitude, longitude, depth_km, magnitude, rms_s, semi_major_km,
		depth_uncertainty_km, method, earth_model, evaluation_mode, created_at, rank = 1 FROM (`+sql+`) h WHERE `+outer+
		` ORDER BY time, id, rank LIMIT 50000`, args...)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(r pgx.CollectableRow) (Hypocenter, error) {
		var h Hypocenter
		var id uuid.UUID
		err := r.Scan(&id, &h.Time, &h.Type, &h.Latitude, &h.Longitude, &h.DepthKm, &h.Magnitude, &h.RMSS, &h.SemiMajorKm,
			&h.DepthUncertaintyKm, &h.Method, &h.EarthModel, &h.EvaluationMode, &h.CreatedAt, &h.Preferred)
		h.ID, h.Time, h.CreatedAt = id.String(), h.Time.UTC(), h.CreatedAt.UTC()
		return h, err
	})
}

// locate writes an origin: the locator's (locator on the event), or an analyst's manual origin (its editor).
func (a *API) locate(w http.ResponseWriter, r *http.Request) {
	t, ok := a.Auth.Require(w, r, anyToken)
	if !ok {
		return
	}
	var l Location
	if err := decode(r, &l); err != nil {
		fail(w, err)
		return
	}
	if err := l.check(); err != nil {
		fail(w, err)
		return
	}
	perm := permEventLocate
	if l.Origin.EvaluationMode == "manual" {
		perm = permEventUpdate
	}
	if _, _, _, err := a.eventIn(r.Context(), t, r.PathValue("id"), perm); err != nil {
		fail(w, err)
		return
	}
	e, err := a.Store.Locate(r.Context(), r.PathValue("id"), l, t.Subject, false)
	if errors.Is(err, ErrStale) {
		fail(w, err)
		return
	}
	if err != nil {
		fail(w, err)
		return
	}
	a.Hub.Wake()
	writeJSON(w, http.StatusOK, e)
}

func (a *API) hypocenters(w http.ResponseWriter, r *http.Request) {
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
	end, err := timeParam(q.Get("end"), time.Now().UTC().Add(time.Hour))
	if err != nil {
		fail(w, err)
		return
	}
	start, err := timeParam(q.Get("start"), end.AddDate(0, 0, -30))
	if err != nil {
		fail(w, err)
		return
	}
	kind, all := q.Get("origin"), false
	switch {
	case kind == "" || kind == "preferred":
		kind = ""
	case kind == "all":
		kind, all = "", true
	case !originKinds[kind]:
		fail(w, invalid("origin must be preferred, all, manual, relocated, absolute or homogeneous"))
		return
	}
	if o := q.Get("origins"); o == "all" {
		all = true
	} else if o != "" && o != "preferred" {
		fail(w, invalid("origins must be preferred or all"))
		return
	}
	rows, err := a.Store.Hypocenters(r.Context(), c.ID, v.ID, start, end, list(q.Get("type")), list(q.Get("status")), kind, all)
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"rows": rows})
}
