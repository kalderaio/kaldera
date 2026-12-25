package events

// Picks are records of their own: the pickers write every pick they make, an event links the ones it uses by id,
// and an origin's arrivals refer to them. A pick no live event links is unassociated, kept for the volcano's
// picks.retention_days so the associator (or an analyst) can use it again.

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

const (
	maxPickWindow = 48 * time.Hour
	maxPickList   = 20_000
	lockKeyUpkeep = 0x63646e0b // one replica prunes picks and origins at a time
)

// ErrPickInUse is returned when an origin would become preferred while another event's preferred origin uses one
// of its picks.
var ErrPickInUse = errors.New("a pick of this origin is used by another event's preferred origin")

const pickCols = `r.id, r.sid, r.phase, r.time, r.uncertainty_s, r.probability, r.polarity, r.onset, r.mode, r.author, r.method,
	r.created_at, r.used_by`

func scanPick(r pgx.Row, extra ...any) (Pick, error) {
	var p Pick
	var id uuid.UUID
	var usedBy *uuid.UUID
	var created time.Time
	dest := append(extra, &id, &p.SID, &p.Phase, &p.Time, &p.UncertaintyS, &p.Probability, &p.Polarity, &p.Onset, &p.Mode,
		&p.Author, &p.Method, &created, &usedBy)
	if err := r.Scan(dest...); err != nil {
		return p, err
	}
	p.ID, p.Time = id.String(), p.Time.UTC()
	created = created.UTC()
	p.CreatedAt = &created
	if usedBy != nil {
		p.UsedBy = usedBy.String()
	}
	return p, nil
}

// picksFor fills each event's picks.
func picksFor(ctx context.Context, q querier, ids []string, at map[string]int, evs []Event) error {
	rows, err := q.Query(ctx, `SELECT ep.event_id, `+pickCols+` FROM event_picks ep JOIN pick_records r ON r.id = ep.pick_id
		WHERE ep.event_id = ANY($1::uuid[]) ORDER BY r.time, r.sid, r.phase`, ids)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var eid uuid.UUID
		p, err := scanPick(rows, &eid)
		if err != nil {
			return err
		}
		i := at[eid.String()]
		evs[i].Picks = append(evs[i].Picks, p)
	}
	return rows.Err()
}

func sameUncertainty(a, b *float64) bool {
	return (a == nil) == (b == nil) && (a == nil || *a == *b)
}

// samePick reports whether an incoming pick says what the stored one does.
func samePick(stored, in Pick) bool {
	return stored.SID == in.SID && stored.Phase == in.Phase && stored.Time.Equal(in.Time) &&
		sameUncertainty(stored.UncertaintyS, in.UncertaintyS) && stored.Polarity == in.Polarity && stored.Onset == in.Onset
}

func insertPick(ctx context.Context, tx pgx.Tx, id, catalogue, volcano string, p Pick) error {
	_, err := tx.Exec(ctx, `INSERT INTO pick_records (id, catalogue, volcano, sid, phase, time, uncertainty_s, probability, polarity,
		onset, mode, author, method) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`, id, catalogue, volcano,
		p.SID, p.Phase, p.Time, p.UncertaintyS, p.Probability, p.Polarity, p.Onset, p.Mode, p.Author, p.Method)
	return err
}

// linkPicks makes the event link exactly these picks. A pick naming a stored pick of the catalogue and volcano that
// it does not change is linked as it is; any other becomes a new pick (an analyst's moved pick is a new one, and
// the old one stays). With keepIDs, a pick whose id is not stored is created under that id (an import whose
// arrivals refer to it). It returns the picks as linked.
func linkPicks(ctx context.Context, tx pgx.Tx, eventID, catalogue, volcano string, picks []Pick, keepIDs bool) ([]Pick, error) {
	var ids []string
	for _, p := range picks {
		if p.ID != "" {
			ids = append(ids, p.ID)
		}
	}
	stored := map[string]Pick{}
	if len(ids) > 0 {
		rows, err := tx.Query(ctx, `SELECT `+pickCols+` FROM pick_records r WHERE r.id = ANY($1::uuid[]) AND r.catalogue = $2
			AND r.volcano = $3`, ids, catalogue, volcano)
		if err != nil {
			return nil, err
		}
		for rows.Next() {
			p, err := scanPick(rows)
			if err != nil {
				rows.Close()
				return nil, err
			}
			stored[p.ID] = p
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return nil, err
		}
	}
	exists := func(id string) (bool, error) {
		var n int
		err := tx.QueryRow(ctx, `SELECT count(*) FROM pick_records WHERE id = $1`, id).Scan(&n)
		return n > 0, err
	}
	out := make([]Pick, len(picks))
	for i, p := range picks {
		if s, ok := stored[p.ID]; ok && samePick(s, p) {
			out[i] = s
			continue
		}
		id := uuid.New().String()
		if keepIDs && p.ID != "" {
			taken, err := exists(p.ID)
			if err != nil {
				return nil, err
			}
			if !taken {
				id = p.ID
			}
		}
		if err := insertPick(ctx, tx, id, catalogue, volcano, p); err != nil {
			return nil, err
		}
		p.ID = id
		out[i] = p
	}
	if _, err := tx.Exec(ctx, `DELETE FROM event_picks WHERE event_id = $1`, eventID); err != nil {
		return nil, err
	}
	for _, p := range out {
		if _, err := tx.Exec(ctx, `INSERT INTO event_picks (event_id, pick_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
			eventID, p.ID); err != nil {
			return nil, err
		}
	}
	return out, nil
}

// PicksInput is what a picker posts: picks it made, associated or not.
type PicksInput struct {
	Catalogue string `json:"catalogue"`
	Volcano   string `json:"volcano"`
	Picks     []Pick `json:"picks"`
}

func (in *PicksInput) check(volcanoes map[string]Volcano, author string) error {
	if _, ok := volcanoes[in.Volcano]; !ok {
		return invalid("unknown volcano %q", in.Volcano)
	}
	if len(in.Picks) == 0 || len(in.Picks) > maxPicks {
		return invalid("1 to %d picks", maxPicks)
	}
	for i := range in.Picks {
		k := &in.Picks[i]
		if !strings.HasPrefix(k.SID, "FDSN:") || len(k.SID) > 64 {
			return invalid("pick %d: sid must be an FDSN source identifier", i)
		}
		if !phases[k.Phase] || !polarity[k.Polarity] || !onsets[k.Onset] {
			return invalid("pick %d: phase must be P, S or end; polarity up, down or uncertain; onset impulsive or emergent", i)
		}
		if k.Time.IsZero() {
			return invalid("pick %d: time is required", i)
		}
		if k.Mode == "" {
			k.Mode = "automatic"
		}
		if !modes[k.Mode] {
			return invalid("pick %d: mode must be manual or automatic", i)
		}
		if k.UncertaintyS != nil && !(*k.UncertaintyS >= 0 && *k.UncertaintyS < 60) {
			return invalid("pick %d: uncertainty_s must be 0 to 60", i)
		}
		if k.Probability != nil && !(*k.Probability >= 0 && *k.Probability <= 1) {
			return invalid("pick %d: probability must be 0 to 1", i)
		}
		if len(k.Method) > 64 {
			return invalid("pick %d: method is at most 64 characters", i)
		}
		k.ID, k.UsedBy, k.EventIDs, k.CreatedAt = "", "", nil, nil
		k.Time, k.Author = k.Time.UTC(), author
	}
	return nil
}

// AddPicks stores picks no event links yet, returning them with their ids.
func (s *Store) AddPicks(ctx context.Context, catalogue string, in PicksInput) ([]Pick, error) {
	out := make([]Pick, len(in.Picks))
	err := s.inTx(ctx, func(tx pgx.Tx) error {
		now := time.Now().UTC()
		for i, p := range in.Picks {
			p.ID = uuid.New().String()
			if err := insertPick(ctx, tx, p.ID, catalogue, in.Volcano, p); err != nil {
				return err
			}
			p.CreatedAt = &now
			out[i] = p
		}
		return nil
	})
	return out, err
}

// PickQuery selects picks of a volcano in [Start, End): State unassociated (no live event links them), associated,
// or all; optionally of one stream.
type PickQuery struct {
	Catalogue, Volcano string
	Start, End         time.Time
	State              string
	SID                string
}

// Picks lists picks oldest first, each with the live events that link it.
func (s *Store) Picks(ctx context.Context, q PickQuery) ([]Pick, error) {
	where := `r.catalogue = $1 AND r.volcano = $2 AND r.time >= $3 AND r.time < $4`
	args := []any{q.Catalogue, q.Volcano, q.Start, q.End}
	linked := `EXISTS (SELECT 1 FROM event_picks ep JOIN events e ON e.id = ep.event_id WHERE ep.pick_id = r.id AND e.deleted_at IS NULL)`
	switch q.State {
	case "unassociated":
		where += ` AND NOT ` + linked
	case "associated":
		where += ` AND ` + linked
	}
	if q.SID != "" {
		args = append(args, q.SID)
		where += ` AND r.sid = $5`
	}
	rows, err := s.db.Query(ctx, `SELECT COALESCE((SELECT array_agg(ep.event_id::text ORDER BY ep.event_id) FROM event_picks ep
		JOIN events e ON e.id = ep.event_id WHERE ep.pick_id = r.id AND e.deleted_at IS NULL), '{}'), `+pickCols+`
		FROM pick_records r WHERE `+where+` ORDER BY r.time, r.sid, r.phase LIMIT `+strconv.Itoa(maxPickList+1), args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Pick
	for rows.Next() {
		var evs []string
		p, err := scanPick(rows, &evs)
		if err != nil {
			return nil, err
		}
		p.EventIDs = evs
		out = append(out, p)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if len(out) > maxPickList {
		return nil, invalid("more than %d picks; narrow the window", maxPickList)
	}
	if out == nil {
		out = []Pick{}
	}
	return out, nil
}

// Upkeep prunes, for each volcano: unassociated picks older than its retention that no origin refers to, and
// automatic origins beyond its max_automatic_origins per event (never manual, preferred or relocated ones, nor one
// a magnitude, moment tensor or mechanism refers to).
func (s *Store) Upkeep(ctx context.Context, cfg Config, now time.Time) (picks, origins int64, err error) {
	err = s.inTx(ctx, func(tx pgx.Tx) error {
		var got bool
		if err := tx.QueryRow(ctx, `SELECT pg_try_advisory_xact_lock($1)`, lockKeyUpkeep).Scan(&got); err != nil || !got {
			return err
		}
		for _, v := range cfg.Volcanoes {
			before := now.AddDate(0, 0, -v.pickRetentionDays())
			tag, err := tx.Exec(ctx, `DELETE FROM pick_records r WHERE r.volcano = $1 AND r.time < $2
				AND NOT EXISTS (SELECT 1 FROM event_picks ep WHERE ep.pick_id = r.id)
				AND NOT EXISTS (SELECT 1 FROM origin_arrivals a WHERE a.pick_id = r.id)`, v.ID, before)
			if err != nil {
				return err
			}
			picks += tag.RowsAffected()
			tag, err = tx.Exec(ctx, `DELETE FROM origins WHERE id IN (
				SELECT o.id FROM (SELECT o.id, o.event_id, row_number() OVER (PARTITION BY o.event_id ORDER BY o.created_at DESC) AS n
					FROM origins o JOIN events e ON e.id = o.event_id
					WHERE e.volcano = $1 AND o.evaluation_mode = 'automatic' AND NOT (`+relocatedMethod+`)) o
				JOIN events e ON e.id = o.event_id
				WHERE o.n > $2 AND e.preferred_origin_id IS DISTINCT FROM o.id AND e.magnitude_origin_id IS DISTINCT FROM o.id
					AND NOT EXISTS (SELECT 1 FROM moment_tensors m WHERE m.origin_id = o.id)
					AND NOT EXISTS (SELECT 1 FROM amplitudes a WHERE a.origin_id = o.id AND a.evaluation_mode = 'manual')
					AND NOT (e.magnitudes @> jsonb_build_array(jsonb_build_object('origin_id', o.id::text, 'evaluation_mode', 'manual')))
					AND NOT (e.focal_mechanism IS NOT NULL AND e.focal_mechanism ->> 'origin_id' = o.id::text))`,
				v.ID, v.maxAutomaticOrigins())
			if err != nil {
				return err
			}
			origins += tag.RowsAffected()
		}
		// Magnitudes of pruned origins go with them.
		_, err := tx.Exec(ctx, `UPDATE events e SET magnitudes = COALESCE((SELECT jsonb_agg(m) FROM jsonb_array_elements(e.magnitudes) m
			WHERE COALESCE(m ->> 'origin_id', '') = '' OR EXISTS (SELECT 1 FROM origins o WHERE o.id::text = m ->> 'origin_id')), '[]'::jsonb)
			WHERE EXISTS (SELECT 1 FROM jsonb_array_elements(e.magnitudes) m WHERE COALESCE(m ->> 'origin_id', '') <> ''
				AND NOT EXISTS (SELECT 1 FROM origins o WHERE o.id::text = m ->> 'origin_id'))`)
		return err
	})
	return picks, origins, err
}

// RunUpkeep prunes every hour until ctx ends.
func (s *Store) RunUpkeep(ctx context.Context, cfg func() Config) {
	for {
		p, o, err := s.Upkeep(ctx, cfg(), time.Now().UTC())
		switch {
		case err != nil && ctx.Err() == nil:
			slog.Warn("events: upkeep", "err", err)
		case p > 0 || o > 0:
			slog.Info("events: upkeep", "picks", p, "origins", o)
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(time.Hour):
		}
	}
}

func (a *API) addPicks(w http.ResponseWriter, r *http.Request) {
	t, ok := a.Auth.Require(w, r, anyToken)
	if !ok {
		return
	}
	var in PicksInput
	if err := decode(r, &in); err != nil {
		fail(w, err)
		return
	}
	c, _, err := a.permit(r.Context(), t, in.Catalogue, permEventCreate)
	if err == nil && c.Kind == "external" {
		err = invalid("an external catalogue's picks are imported")
	}
	if err != nil {
		fail(w, err)
		return
	}
	if err := in.check(a.cfg().byID(), t.Subject); err != nil {
		fail(w, err)
		return
	}
	ps, err := a.Store.AddPicks(r.Context(), c.ID, in)
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"picks": ps})
}

func (a *API) listPicks(w http.ResponseWriter, r *http.Request) {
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
	start, err := timeParam(q.Get("start"), end.Add(-time.Hour))
	if err != nil {
		fail(w, err)
		return
	}
	if !end.After(start) || end.Sub(start) > maxPickWindow {
		fail(w, invalid("the window is at most 2 days, start before end"))
		return
	}
	state := q.Get("state")
	if state == "" {
		state = "all"
	}
	if state != "all" && state != "unassociated" && state != "associated" {
		fail(w, invalid("state must be unassociated, associated or all"))
		return
	}
	ps, err := a.Store.Picks(r.Context(), PickQuery{Catalogue: c.ID, Volcano: v.ID, Start: start, End: end, State: state, SID: q.Get("sid")})
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"picks": ps})
}
