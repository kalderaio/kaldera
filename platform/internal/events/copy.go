package events

// Copying events into a catalogue, and proposing one back to main.

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/openkaldera/kaldera/platform/internal/auth"
	"github.com/openkaldera/kaldera/platform/internal/authz"
)

const maxCopy = 5000

// CopyInput names the events to copy: by id, or a selection of another catalogue.
type CopyInput struct {
	Events        []string    `json:"events"`
	FromCatalogue string      `json:"from_catalogue"`
	Filter        *CopyFilter `json:"filter"`
}

// CopyFilter selects events in [Start, End): of one volcano (default every one the target covers), of types and
// statuses (default every status but rejected).
type CopyFilter struct {
	Volcano  string    `json:"volcano"`
	Types    []string  `json:"types"`
	Statuses []string  `json:"statuses"`
	Start    time.Time `json:"start"`
	End      time.Time `json:"end"`
}

// copyEvent creates in catalogue a copy of src: its window, type, certainty, picks, magnitudes, focal mechanism,
// preferred origin and files, with derived_from naming src. It returns the new id.
func (s *Store) copyEvent(ctx context.Context, tx pgx.Tx, src Event, catalogue, author, principal, mode, status, note string) (string, error) {
	id := uuid.New().String()
	from := DerivedFrom{Catalogue: src.Catalogue, Event: src.ID, Version: src.Version}
	if _, err := tx.Exec(ctx, `INSERT INTO events (id, catalogue, volcano, time, duration_s, type, certainty, evaluation_mode,
		evaluation_status, first_station, note, method, author, magnitude, magnitude_type, magnitude_method, energy_j,
		energy_method, measured_at, magnitudes, derived_from, author_principal, focal_mechanism)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23)`,
		id, catalogue, src.Volcano, src.Time, src.DurationS, src.Type, src.Certainty, mode, status, src.FirstStation, note,
		src.Method, author, src.Magnitude, src.MagnitudeType, src.MagnitudeMethod, src.EnergyJ, src.EnergyMethod,
		src.MeasuredAt, src.Magnitudes, from, principal, src.FocalMechanism); err != nil {
		return "", err
	}
	picks := make([]Pick, len(src.Picks))
	for i, p := range src.Picks {
		p.ID = ""
		picks[i] = p
	}
	linked, err := linkPicks(ctx, tx, id, catalogue, src.Volcano, picks, false)
	if err != nil {
		return "", err
	}
	if o := src.Origin; o != nil {
		arrivals := make([]Arrival, 0, len(o.Arrivals))
		for _, a := range o.Arrivals {
			if slices.ContainsFunc(linked, func(p Pick) bool { return p.SID == a.SID && p.Phase == a.Phase }) {
				a.PickID = ""
				arrivals = append(arrivals, a)
			}
		}
		oid, err := insertOrigin(ctx, tx, id, *o, arrivals, linked, o.Author, 1)
		if err != nil {
			return "", err
		}
		mags := []MagnitudeEntry{}
		for _, g := range src.Magnitudes {
			switch g.OriginID {
			case "":
				mags = append(mags, g)
			case o.ID:
				g.OriginID = oid
				mags = append(mags, g)
			}
		}
		magOrigin := ""
		if src.MagnitudeOriginID == o.ID {
			magOrigin = oid
		}
		if _, err := tx.Exec(ctx, `UPDATE events SET magnitudes = $2, magnitude_origin_id = $3 WHERE id = $1`, id, mags, nullUUID(magOrigin)); err != nil {
			return "", err
		}
		if err := choosePreferred(ctx, tx, id, "", "", false); err != nil {
			return "", err
		}
	}
	if err := copyFiles(ctx, tx, src.ID, id); err != nil {
		return "", err
	}
	_, err = record(ctx, tx, id, author, "create")
	return id, err
}

// Copy copies events into catalogue as preliminary events of author (whose principal is principal), in one
// transaction; it returns the new ids in the order of srcs.
func (s *Store) Copy(ctx context.Context, catalogue string, srcs []Event, author, principal string) ([]string, error) {
	ids := make([]string, 0, len(srcs))
	err := s.inTx(ctx, func(tx pgx.Tx) error {
		var ts []authz.Tuple
		for _, src := range srcs {
			id, err := s.copyEvent(ctx, tx, src, catalogue, author, principal, src.EvaluationMode, "preliminary", src.Note)
			if err != nil {
				return err
			}
			ids = append(ids, id)
			ts = append(ts, eventTuples(catalogue, id, principal)...)
		}
		return s.relate(ctx, ts, nil)
	})
	return ids, err
}

// Selection returns a catalogue's events (not deleted) matching f in the volcanoes, oldest first, at most limit;
// more is an error.
func (s *Store) Selection(ctx context.Context, catalogue string, volcanoes []string, f CopyFilter, limit int) ([]Event, error) {
	where := []string{"catalogue = $1", "volcano = ANY($2)", "time >= $3", "time < $4", "deleted_at IS NULL"}
	args := []any{catalogue, volcanoes, f.Start, f.End}
	if len(f.Types) > 0 {
		args = append(args, f.Types)
		where = append(where, fmt.Sprintf("type = ANY($%d)", len(args)))
	}
	if len(f.Statuses) > 0 {
		args = append(args, f.Statuses)
		where = append(where, fmt.Sprintf("evaluation_status = ANY($%d)", len(args)))
	} else {
		where = append(where, "evaluation_status <> 'rejected'")
	}
	args = append(args, limit+1)
	rows, err := s.db.Query(ctx, `SELECT `+eventCols+` FROM events WHERE `+strings.Join(where, " AND ")+
		fmt.Sprintf(` ORDER BY time, id LIMIT $%d`, len(args)), args...)
	if err != nil {
		return nil, err
	}
	evs, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (Event, error) { return scanEvent(r) })
	if err != nil {
		return nil, err
	}
	if len(evs) > limit {
		return nil, invalid("more than %d events; narrow the selection", limit)
	}
	return evs, details(ctx, s.db, evs)
}

// Propose creates in main a preliminary manual event from src, unless one proposed from the same version exists.
func (s *Store) Propose(ctx context.Context, src Event, author, principal, note string) (Event, error) {
	var out Event
	err := s.inTx(ctx, func(tx pgx.Tx) error {
		// Serialises proposals of one event, so two at once do not both pass the check below.
		if _, err := get(ctx, tx, src.ID, true); err != nil {
			return err
		}
		var existing uuid.UUID
		err := tx.QueryRow(ctx, `SELECT id FROM events WHERE catalogue = 'main' AND derived_from ->> 'event' = $1
			AND (derived_from ->> 'version')::int = $2 AND deleted_at IS NULL LIMIT 1`, src.ID, src.Version).Scan(&existing)
		if err == nil {
			return &ExistsError{ID: existing.String(), Msg: "this version of the event was already proposed"}
		}
		if !errors.Is(err, pgx.ErrNoRows) {
			return err
		}
		id, err := s.copyEvent(ctx, tx, src, Main, author, principal, "manual", "preliminary", note)
		if err != nil {
			return err
		}
		if err := s.relate(ctx, eventTuples(Main, id, principal), nil); err != nil {
			return err
		}
		out, err = get(ctx, tx, id, false)
		return err
	})
	return out, err
}

func (a *API) copyEvents(w http.ResponseWriter, r *http.Request) {
	t, ok := a.Auth.Require(w, r, anyToken)
	if !ok {
		return
	}
	var in CopyInput
	if err := decode(r, &in); err != nil {
		fail(w, err)
		return
	}
	target, _, err := a.permit(r.Context(), t, r.PathValue("id"), permEventCreate)
	if err != nil {
		fail(w, err)
		return
	}
	if target.ID == Main {
		fail(w, invalid("events reach the main catalogue by proposing them"))
		return
	}
	if target.Kind == "external" {
		fail(w, invalid("an external catalogue's events are imported, not copied"))
		return
	}
	var srcs []Event
	switch {
	case len(in.Events) > 0 && in.Filter == nil && in.FromCatalogue == "":
		srcs, err = a.copySources(r, t, target, in.Events)
	case len(in.Events) == 0 && in.Filter != nil:
		srcs, err = a.copySelection(r, t, target, in.FromCatalogue, *in.Filter)
	default:
		err = invalid("give either events, or from_catalogue and filter")
	}
	if err != nil {
		fail(w, err)
		return
	}
	ids, err := a.Store.Copy(r.Context(), target.ID, srcs, t.Subject, t.Principal)
	if err != nil {
		fail(w, err)
		return
	}
	a.Hub.Wake()
	writeJSON(w, http.StatusCreated, map[string]any{"created": ids})
}

func (a *API) copySources(r *http.Request, t auth.Token, target Catalogue, ids []string) ([]Event, error) {
	if len(ids) > maxCopy {
		return nil, invalid("at most %d events per copy", maxCopy)
	}
	seen := map[string]bool{}
	srcs := make([]Event, 0, len(ids))
	for _, id := range ids {
		if seen[id] {
			continue
		}
		seen[id] = true
		e, err := a.Store.Get(r.Context(), id)
		if err == nil && e.DeletedAt != nil {
			err = ErrNotFound
		}
		if err != nil {
			return nil, fmt.Errorf("event %s: %w", id, err)
		}
		srcs = append(srcs, e)
	}
	readable, err := a.readable(r.Context(), t, srcs)
	if err != nil {
		return nil, err
	}
	for i, e := range srcs {
		if !readable[i] && e.Catalogue == Main {
			return nil, fmt.Errorf("event %s: %w: reading it is not allowed", e.ID, errForbidden)
		}
		if !readable[i] {
			return nil, fmt.Errorf("event %s: %w", e.ID, ErrNotFound)
		}
		if !target.hasVolcano(e.Volcano) {
			return nil, invalid("event %s: catalogue %s does not cover volcano %s", e.ID, target.ID, e.Volcano)
		}
	}
	return srcs, nil
}

// readable checks which of the events the caller may read, in batches.
func (a *API) readable(ctx context.Context, t auth.Token, evs []Event) ([]bool, error) {
	reqs := make([]authz.Request, len(evs))
	for i, e := range evs {
		reqs[i] = authz.Request{Permission: permEventGet, Resource: e.Name}
	}
	out, err := a.Store.Authz.BatchCheckToken(ctx, t, reqs)
	if err != nil {
		return nil, err
	}
	for i, e := range evs {
		if !out[i] && a.Store.heal(ctx, e) {
			r, err := a.can(ctx, t, e.Name, permEventGet)
			if err != nil {
				return nil, err
			}
			out[i] = r[permEventGet]
		}
	}
	return out, nil
}

func (a *API) copySelection(r *http.Request, t auth.Token, target Catalogue, from string, f CopyFilter) ([]Event, error) {
	src, _, err := a.permit(r.Context(), t, from, permCatalogueGet)
	if err != nil {
		return nil, err
	}
	if f.Start.IsZero() || f.End.IsZero() || !f.Start.Before(f.End) {
		return nil, invalid("filter needs a start before its end")
	}
	var volcanoes []string
	if f.Volcano != "" {
		if !target.hasVolcano(f.Volcano) {
			return nil, invalid("catalogue %s does not cover volcano %s", target.ID, f.Volcano)
		}
		volcanoes = []string{f.Volcano}
	} else {
		for _, v := range a.cfg().Volcanoes {
			if target.hasVolcano(v.ID) {
				volcanoes = append(volcanoes, v.ID)
			}
		}
	}
	return a.Store.Selection(r.Context(), src.ID, volcanoes, f, maxCopy)
}

func (a *API) propose(w http.ResponseWriter, r *http.Request) {
	t, ok := a.Auth.Require(w, r, anyToken)
	if !ok {
		return
	}
	var in struct {
		Note string `json:"note"`
	}
	if err := decodeOptional(r, &in); err != nil {
		fail(w, err)
		return
	}
	src, c, _, err := a.eventIn(r.Context(), t, r.PathValue("id"), permEventPropose)
	if err == nil && src.DeletedAt != nil {
		err = ErrNotFound
	}
	if err != nil {
		fail(w, err)
		return
	}
	if c.ID == Main {
		fail(w, invalid("the event is already in the main catalogue"))
		return
	}
	note := "proposed from " + c.ID
	if in.Note != "" {
		note += ": " + in.Note
	}
	if len(note) > maxNote {
		fail(w, invalid("note is too long"))
		return
	}
	e, err := a.Store.Propose(r.Context(), src, t.Subject, t.Principal, note)
	if err != nil {
		fail(w, err)
		return
	}
	a.Hub.Wake()
	w.Header().Set("ETag", etag(e.Version))
	w.Header().Set("Location", "/v1/events/"+e.ID)
	writeJSON(w, http.StatusCreated, e)
}

// decodeOptional decodes a body that may be empty.
func decodeOptional(r *http.Request, v any) error {
	b, err := io.ReadAll(http.MaxBytesReader(nil, r.Body, 1<<20))
	if err != nil {
		return invalid("body: %v", err)
	}
	if strings.TrimSpace(string(b)) == "" {
		return nil
	}
	r.Body = io.NopCloser(strings.NewReader(string(b)))
	return decode(r, v)
}
