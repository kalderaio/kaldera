package events

import (
	"context"
	"embed"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/openkaldera/kaldera/platform/internal/authz"
	"github.com/openkaldera/kaldera/platform/internal/migrate"
)

//go:embed migrations/*.sql
var migrationFiles embed.FS

const (
	lockKeyEvents  = 0x63646e05 // "cdn" 05: migrations
	lockKeyOutbox  = 0x63646e06 // the one Kafka publisher among the replicas
	notifyChannel  = "event_changes"
	migrationTable = "events_schema_migrations"
)

// Migrations returns the embedded migrations, checked for layout and lint.
func Migrations() ([]migrate.Migration, error) {
	ms, err := migrate.Load(migrationFiles, "migrations")
	if err != nil {
		return nil, err
	}
	for _, m := range ms {
		if err := migrate.Lint(m, migrate.Postgres); err != nil {
			return nil, err
		}
	}
	return ms, nil
}

// MigrateCommand runs "events migrate up|status|check" (the Kubernetes migration Job runs "up").
func MigrateCommand(ctx context.Context, dsn, action string, out io.Writer) int {
	pool, err := pgxpool.New(ctx, dsn)
	if err != nil {
		fmt.Fprintln(out, "connect:", err)
		return 1
	}
	defer pool.Close()
	ms, err := Migrations()
	if err != nil {
		fmt.Fprintln(out, err)
		return 1
	}
	return migrate.Command(ctx, &migrate.PG{Pool: pool, Table: migrationTable, LockKey: lockKeyEvents}, ms, action, out)
}

// Store is the catalogue in PostgreSQL. Authz answers checks and holds the relationships the store writes with its
// changes, in the same transaction.
type Store struct {
	db    *pgxpool.Pool
	Authz *authz.Authorizer

	reconciled atomic.Bool
	healed     sync.Map
}

// Open connects; mode "auto" applies pending migrations, "check" refuses to start while any are pending.
func Open(ctx context.Context, dsn, mode string) (*Store, error) {
	pool, err := pgxpool.New(ctx, dsn)
	if err != nil {
		return nil, err
	}
	ms, err := Migrations()
	if err != nil {
		pool.Close()
		return nil, err
	}
	m := &migrate.PG{Pool: pool, Table: migrationTable, LockKey: lockKeyEvents}
	switch mode {
	case "", "auto":
		_, err = m.Up(ctx, ms)
	case "check":
		err = m.Check(ctx, ms)
	default:
		err = fmt.Errorf("events: migrate mode must be auto or check, not %q", mode)
	}
	if err != nil {
		pool.Close()
		return nil, err
	}
	return &Store{db: pool}, nil
}

func (s *Store) Close() { s.db.Close() }

// Ping checks the database, for readiness.
func (s *Store) Ping(ctx context.Context) error { return s.db.Ping(ctx) }

// Types returns the vocabulary in display order.
func (s *Store) Types(ctx context.Context) ([]Type, error) {
	rows, err := s.db.Query(ctx, `SELECT code, name_en, name_id, color, observation, sort, active FROM event_types ORDER BY sort, code`)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(r pgx.CollectableRow) (Type, error) {
		var t Type
		err := r.Scan(&t.Code, &t.NameEN, &t.NameID, &t.Color, &t.Observation, &t.Sort, &t.Active)
		return t, err
	})
}

// TypeSet returns the active codes, for validation.
func (s *Store) TypeSet(ctx context.Context) (map[string]bool, error) {
	ts, err := s.Types(ctx)
	if err != nil {
		return nil, err
	}
	m := map[string]bool{}
	for _, t := range ts {
		if t.Active {
			m[t.Code] = true
		}
	}
	return m, nil
}

const eventCols = `id, catalogue, volcano, time, duration_s, type, certainty, evaluation_mode, evaluation_status, first_station, note,
	method, author, created_at, updated_at, version, deleted_at, magnitude, magnitude_type, magnitude_method, energy_j,
	energy_method, measured_at, magnitudes, classification, derived_from, author_principal, source,
	focal_mechanism, preferred_origin_id, preferred_origin_by, magnitude_origin_id, preferred_moment_tensor_id,
	preferred_moment_tensor_by`

func scanEvent(r pgx.Row) (Event, error) {
	var e Event
	var id uuid.UUID
	var prefOrigin, magOrigin, prefMT *uuid.UUID
	err := r.Scan(&id, &e.Catalogue, &e.Volcano, &e.Time, &e.DurationS, &e.Type, &e.Certainty, &e.EvaluationMode, &e.EvaluationStatus,
		&e.FirstStation, &e.Note, &e.Method, &e.Author, &e.CreatedAt, &e.UpdatedAt, &e.Version, &e.DeletedAt, &e.Magnitude,
		&e.MagnitudeType, &e.MagnitudeMethod, &e.EnergyJ, &e.EnergyMethod, &e.MeasuredAt, &e.Magnitudes, &e.Classification, &e.DerivedFrom,
		&e.authorPrincipal, &e.Source, &e.FocalMechanism, &prefOrigin, &e.PreferredOriginBy, &magOrigin, &prefMT,
		&e.PreferredMomentTensorBy)
	if err != nil {
		return e, err
	}
	e.ID = id.String()
	e.PreferredOriginID, e.MagnitudeOriginID, e.PreferredMomentTensorID = uuidString(prefOrigin), uuidString(magOrigin), uuidString(prefMT)
	e.MomentTensors = []MomentTensor{}
	e.Name = eventName(e.Catalogue, e.ID)
	if e.Magnitudes == nil {
		e.Magnitudes = []MagnitudeEntry{}
	}
	e.Time = e.Time.UTC()
	e.Picks, e.Amplitudes = []Pick{}, []Amplitude{}
	return e, err
}

func uuidString(u *uuid.UUID) string {
	if u == nil {
		return ""
	}
	return u.String()
}

// nullUUID is a uuid parameter, NULL when empty.
func nullUUID(s string) any {
	if s == "" {
		return nil
	}
	return s
}

type querier interface {
	Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error)
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
}

// details fills picks and amplitudes for a batch of events.
func details(ctx context.Context, q querier, evs []Event) error {
	if len(evs) == 0 {
		return nil
	}
	ids := make([]string, len(evs))
	at := map[string]int{}
	for i, e := range evs {
		ids[i] = e.ID
		at[e.ID] = i
	}
	if err := picksFor(ctx, q, ids, at, evs); err != nil {
		return err
	}
	rows, err := q.Query(ctx, `SELECT event_id, sid, type, value, unit, begin_at, end_at, period_s, snr, method, evaluation_mode,
		magnitude_type, station_magnitude, excluded, author, origin_id FROM amplitudes
		WHERE event_id = ANY($1::uuid[]) ORDER BY sid, type, evaluation_mode, origin_id`, ids)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var id uuid.UUID
		var oid *uuid.UUID
		var a Amplitude
		if err := rows.Scan(&id, &a.SID, &a.Type, &a.Value, &a.Unit, &a.Begin, &a.End, &a.PeriodS, &a.SNR, &a.Method, &a.EvaluationMode,
			&a.MagnitudeType, &a.StationMagnitude, &a.Excluded, &a.Author, &oid); err != nil {
			return err
		}
		a.OriginID = uuidString(oid)
		a.Begin, a.End = a.Begin.UTC(), a.End.UTC()
		i := at[id.String()]
		evs[i].Amplitudes = append(evs[i].Amplitudes, a)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	rows.Close()
	if err := originsFor(ctx, q, evs, at); err != nil {
		return err
	}
	return momentTensorsFor(ctx, q, ids, at, evs)
}

func get(ctx context.Context, q querier, id string, lock bool) (Event, error) {
	if _, err := uuid.Parse(id); err != nil {
		return Event{}, ErrNotFound
	}
	sql := `SELECT ` + eventCols + ` FROM events WHERE id = $1`
	if lock {
		sql += ` FOR UPDATE`
	}
	e, err := scanEvent(q.QueryRow(ctx, sql, id))
	if errors.Is(err, pgx.ErrNoRows) {
		return e, ErrNotFound
	}
	if err != nil {
		return e, err
	}
	evs := []Event{e}
	err = details(ctx, q, evs)
	return evs[0], err
}

// Get returns one event, deleted or not.
func (s *Store) Get(ctx context.Context, id string) (Event, error) {
	return get(ctx, s.db, id, false)
}

// record writes a revision with the event as it now is, and notifies every replica after commit.
func record(ctx context.Context, tx pgx.Tx, id, actor, action string) (Event, error) {
	e, err := get(ctx, tx, id, false)
	if err != nil {
		return e, err
	}
	doc, err := json.Marshal(e)
	if err != nil {
		return e, err
	}
	if _, err := tx.Exec(ctx, `INSERT INTO event_revisions (event_id, version, actor, action, document) VALUES ($1, $2, $3, $4, $5)`,
		id, e.Version, actor, action, doc); err != nil {
		return e, err
	}
	_, err = tx.Exec(ctx, `SELECT pg_notify($1, $2)`, notifyChannel, id+" "+action)
	return e, err
}

func (s *Store) inTx(ctx context.Context, fn func(pgx.Tx) error) error {
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx) //nolint:errcheck // a no-op after commit
	if err := fn(tx); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

// Create stores a new event at version 1. author is the creator's subject, principal its principal.
func (s *Store) Create(ctx context.Context, p parsed, author, principal string) (Event, error) {
	id := uuid.New().String()
	var out Event
	err := s.inTx(ctx, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `INSERT INTO events (id, catalogue, volcano, time, duration_s, type, certainty, evaluation_mode,
			evaluation_status, first_station, note, method, author, author_principal)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
			id, p.Catalogue, p.Volcano, p.time, p.DurationS, p.Type, p.Certainty, p.EvaluationMode, p.EvaluationStatus,
			p.FirstStation, p.Note, p.Method, author, principal); err != nil {
			return err
		}
		if err := s.relate(ctx, eventTuples(p.Catalogue, id, principal), nil); err != nil {
			return err
		}
		if _, err := linkPicks(ctx, tx, id, p.Catalogue, p.Volcano, p.Picks, false); err != nil {
			return err
		}
		var err error
		out, err = record(ctx, tx, id, author, "create")
		return err
	})
	return out, err
}

// ConflictError carries the current event, so the client can show what changed.
type ConflictError struct{ Current Event }

func (c *ConflictError) Error() string { return ErrConflict.Error() }
func (c *ConflictError) Unwrap() error { return ErrConflict }

// change locks the event, checks the caller's version and permission, applies fn and records the revision.
func (s *Store) change(ctx context.Context, id string, ifVersion int, actor, action string, allow func(cur Event) error,
	fn func(tx pgx.Tx, cur Event) error) (Event, error) {
	var out Event
	err := s.inTx(ctx, func(tx pgx.Tx) error {
		cur, err := get(ctx, tx, id, true)
		if err != nil {
			return err
		}
		if ifVersion != cur.Version {
			return &ConflictError{Current: cur}
		}
		if err := allow(cur); err != nil {
			return err
		}
		if err := fn(tx, cur); err != nil {
			return err
		}
		out, err = record(ctx, tx, id, actor, action)
		return err
	})
	return out, err
}

// Update replaces the analyst-editable fields and the picks. When the time window changes, the measurements no
// longer describe the event and are cleared until the magnitude application measures again.
func (s *Store) Update(ctx context.Context, id string, ifVersion int, p parsed, actor string, allow func(cur Event) error) (Event, error) {
	return s.change(ctx, id, ifVersion, actor, "update", func(cur Event) error {
		if cur.DeletedAt != nil {
			return ErrNotFound
		}
		if p.Volcano != cur.Volcano {
			return invalid("an event cannot move to another volcano")
		}
		if p.Catalogue != cur.Catalogue {
			return invalid("an event cannot move to another catalogue")
		}
		return allow(cur)
	}, func(tx pgx.Tx, cur Event) error {
		if _, err := tx.Exec(ctx, `UPDATE events SET time = $2, duration_s = $3, type = $4, certainty = $5, evaluation_mode = $6,
			evaluation_status = $7, first_station = $8, note = $9, method = $10, version = version + 1, updated_at = now()
			WHERE id = $1`, id, p.time, p.DurationS, p.Type, p.Certainty, p.EvaluationMode, p.EvaluationStatus, p.FirstStation,
			p.Note, p.Method); err != nil {
			return err
		}
		if !cur.Time.Equal(p.time) || cur.DurationS != p.DurationS {
			if _, err := tx.Exec(ctx, `DELETE FROM amplitudes WHERE event_id = $1`, id); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx, `UPDATE events SET magnitude = NULL, magnitude_type = '', magnitude_method = '',
				energy_j = NULL, energy_method = '', measured_at = NULL, magnitudes = '[]', magnitude_origin_id = NULL WHERE id = $1`, id); err != nil {
				return err
			}
		}
		_, err := linkPicks(ctx, tx, id, cur.Catalogue, cur.Volcano, p.Picks, false)
		return err
	})
}

// Delete marks the event deleted; it stays in the revisions and can be restored.
func (s *Store) Delete(ctx context.Context, id string, ifVersion int, actor string, allow func(cur Event) error) (Event, error) {
	return s.change(ctx, id, ifVersion, actor, "delete", func(cur Event) error {
		if cur.DeletedAt != nil {
			return ErrNotFound
		}
		return allow(cur)
	}, func(tx pgx.Tx, _ Event) error {
		if _, err := tx.Exec(ctx, `UPDATE events SET deleted_at = now(), version = version + 1, updated_at = now() WHERE id = $1`, id); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, `UPDATE pick_records SET used_by = NULL WHERE used_by = $1`, id)
		return err
	})
}

func (s *Store) Restore(ctx context.Context, id string, actor string) (Event, error) {
	var out Event
	err := s.inTx(ctx, func(tx pgx.Tx) error {
		cur, err := get(ctx, tx, id, true)
		if err != nil {
			return err
		}
		if cur.DeletedAt == nil {
			return invalid("the event is not deleted")
		}
		if _, err := tx.Exec(ctx, `UPDATE events SET deleted_at = NULL, version = version + 1, updated_at = now() WHERE id = $1`, id); err != nil {
			return err
		}
		if err := choosePreferred(ctx, tx, id, "", "", true); err != nil {
			return err
		}
		out, err = record(ctx, tx, id, actor, "restore")
		return err
	})
	return out, err
}

// Measure replaces the magnitude application's amplitudes and magnitudes computed on one origin (m.OriginID; none
// for an event without one), for the event as it was at m.BasedOnVersion; those of other origins, and an analyst's,
// are kept. The preferred magnitude follows the preferred origin. It does not change the version: an analyst's open
// edit stays valid.
func (s *Store) Measure(ctx context.Context, id string, m Measurements, actor string) (Event, error) {
	var out Event
	err := s.inTx(ctx, func(tx pgx.Tx) error {
		cur, err := get(ctx, tx, id, true)
		if err != nil {
			return err
		}
		if cur.DeletedAt != nil {
			return ErrNotFound
		}
		if cur.Version != m.BasedOnVersion {
			return ErrStale
		}
		if m.OriginID != "" && !slices.ContainsFunc(cur.Origins, func(o Origin) bool { return o.ID == m.OriginID }) {
			return invalid("origin_id %s is not one of the event's origins", m.OriginID)
		}
		all := []MagnitudeEntry{}
		for _, g := range cur.Magnitudes {
			if g.EvaluationMode == "manual" || g.OriginID != m.OriginID {
				all = append(all, g)
			}
		}
		for _, g := range m.Magnitudes {
			g.EvaluationMode, g.OriginID = "automatic", m.OriginID
			all = append(all, g)
		}
		if _, err := tx.Exec(ctx, `DELETE FROM amplitudes WHERE event_id = $1 AND evaluation_mode = 'automatic'
			AND origin_id IS NOT DISTINCT FROM $2`, id, nullUUID(m.OriginID)); err != nil {
			return err
		}
		for i := range m.Amplitudes {
			m.Amplitudes[i].EvaluationMode, m.Amplitudes[i].OriginID = "automatic", m.OriginID
		}
		if err := insertAmplitudes(ctx, tx, id, m.Amplitudes, actor); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE events SET magnitudes = $2, measured_at = now() WHERE id = $1`, id, all); err != nil {
			return err
		}
		if err := preferMagnitude(ctx, tx, id, ""); err != nil {
			return err
		}
		out, err = record(ctx, tx, id, actor, "measure")
		return err
	})
	return out, err
}

// Classify stores a suggested type for the event as it was at c.BasedOnVersion. Like measurements, it changes
// neither the version nor the type.
func (s *Store) Classify(ctx context.Context, id string, c ClassificationInput, actor string) (Event, error) {
	var out Event
	err := s.inTx(ctx, func(tx pgx.Tx) error {
		cur, err := get(ctx, tx, id, true)
		if err != nil {
			return err
		}
		if cur.DeletedAt != nil {
			return ErrNotFound
		}
		if cur.Version != c.BasedOnVersion {
			return ErrStale
		}
		doc := Classification{SuggestedType: c.SuggestedType, Confidence: c.Confidence, Probabilities: c.Probabilities,
			SignalClass: c.SignalClass, Features: c.Features, Method: c.Method, Model: c.Model, BasedOnVersion: c.BasedOnVersion,
			At: time.Now().UTC()}
		if doc.Probabilities == nil {
			doc.Probabilities = map[string]float64{}
		}
		if doc.Features == nil {
			doc.Features = map[string]float64{}
		}
		if _, err := tx.Exec(ctx, `UPDATE events SET classification = $2 WHERE id = $1`, id, doc); err != nil {
			return err
		}
		out, err = record(ctx, tx, id, actor, "classify")
		return err
	})
	return out, err
}

// Query selects events for the list.
type Query struct {
	Catalogue      string // default main
	Volcano        string
	Start, End     time.Time
	Types          []string
	Statuses       []string
	Mode           string
	IncludeDeleted bool
	Limit          int
	Before         string // the cursor from a previous page
	Offset         int    // rows to skip (numbered pages); ignored with Before
	IDs            []string
	// AnyTime drops the window: with IDs and neither start nor end given.
	AnyTime bool
}

// filter is the WHERE clause and its arguments for the query's window and filters (not its cursor).
func (q Query) filter() ([]string, []any) {
	if q.Catalogue == "" {
		q.Catalogue = Main
	}
	where := []string{"catalogue = $1", "volcano = $2"}
	args := []any{q.Catalogue, q.Volcano}
	add := func(cond string, v any) {
		args = append(args, v)
		where = append(where, fmt.Sprintf(cond, len(args)))
	}
	if !q.AnyTime {
		add("time >= $%d", q.Start)
		add("time < $%d", q.End)
	}
	if len(q.IDs) > 0 {
		add("id = ANY($%d::uuid[])", q.IDs)
	}
	if !q.IncludeDeleted {
		where = append(where, "deleted_at IS NULL")
	}
	if len(q.Types) > 0 {
		add("type = ANY($%d)", q.Types)
	}
	if len(q.Statuses) > 0 {
		add("evaluation_status = ANY($%d)", q.Statuses)
	}
	if q.Mode != "" {
		add("evaluation_mode = $%d", q.Mode)
	}
	return where, args
}

// Count is how many events the query's window and filters match (for numbered pages).
func (s *Store) Count(ctx context.Context, q Query) (int, error) {
	where, args := q.filter()
	var n int
	err := s.db.QueryRow(ctx, `SELECT count(*) FROM events WHERE `+strings.Join(where, " AND "), args...).Scan(&n)
	return n, err
}

func encodeCursor(e Event) string {
	return base64.RawURLEncoding.EncodeToString([]byte(e.Time.Format(time.RFC3339Nano) + "|" + e.ID))
}

func decodeCursor(c string) (time.Time, string, error) {
	b, err := base64.RawURLEncoding.DecodeString(c)
	if err != nil {
		return time.Time{}, "", invalid("bad cursor")
	}
	t, id, ok := strings.Cut(string(b), "|")
	if !ok {
		return time.Time{}, "", invalid("bad cursor")
	}
	tt, err := time.Parse(time.RFC3339Nano, t)
	if _, err2 := uuid.Parse(id); err != nil || err2 != nil {
		return time.Time{}, "", invalid("bad cursor")
	}
	return tt, id, nil
}

// List returns events newest first, and the cursor of the next page ("" when this is the last).
func (s *Store) List(ctx context.Context, q Query) ([]Event, string, error) {
	where, args := q.filter()
	if q.Before != "" {
		t, id, err := decodeCursor(q.Before)
		if err != nil {
			return nil, "", err
		}
		args = append(args, t, id)
		where = append(where, fmt.Sprintf("(time, id) < ($%d, $%d::uuid)", len(args)-1, len(args)))
	}
	offset := ""
	if q.Before == "" && q.Offset > 0 {
		args = append(args, q.Offset)
		offset = fmt.Sprintf(" OFFSET $%d", len(args))
	}
	args = append(args, q.Limit+1)
	rows, err := s.db.Query(ctx, `SELECT `+eventCols+` FROM events WHERE `+strings.Join(where, " AND ")+
		fmt.Sprintf(` ORDER BY time DESC, id DESC LIMIT $%d`, len(args))+offset, args...)
	if err != nil {
		return nil, "", err
	}
	evs, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (Event, error) { return scanEvent(r) })
	if err != nil {
		return nil, "", err
	}
	next := ""
	if len(evs) > q.Limit {
		evs = evs[:q.Limit]
		next = encodeCursor(evs[len(evs)-1])
	}
	if err := details(ctx, s.db, evs); err != nil {
		return nil, "", err
	}
	return evs, next, nil
}

// Revision is one recorded change.
type Revision struct {
	Seq      int64           `json:"seq"`
	EventID  string          `json:"event_id"`
	Version  int             `json:"version"`
	At       time.Time       `json:"at"`
	Actor    string          `json:"actor"`
	Action   string          `json:"action"`
	Document json.RawMessage `json:"document"`
}

func scanRevision(r pgx.CollectableRow) (Revision, error) {
	var v Revision
	var id uuid.UUID
	err := r.Scan(&v.Seq, &id, &v.Version, &v.At, &v.Actor, &v.Action, &v.Document)
	v.EventID = id.String()
	return v, err
}

// Revisions returns an event's history, oldest first.
func (s *Store) Revisions(ctx context.Context, id string) ([]Revision, error) {
	if _, err := uuid.Parse(id); err != nil {
		return nil, ErrNotFound
	}
	rows, err := s.db.Query(ctx, `SELECT seq, event_id, version, at, actor, action, document FROM event_revisions
		WHERE event_id = $1 ORDER BY seq`, id)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, scanRevision)
}

// Listen calls fn for every change committed by any replica, until ctx ends. It reconnects after an error.
func (s *Store) Listen(ctx context.Context, fn func(id, action string)) {
	for ctx.Err() == nil {
		err := func() error {
			c, err := s.db.Acquire(ctx)
			if err != nil {
				return err
			}
			defer c.Release()
			if _, err := c.Exec(ctx, "LISTEN "+notifyChannel); err != nil {
				return err
			}
			for {
				n, err := c.Conn().WaitForNotification(ctx)
				if err != nil {
					return err
				}
				id, action, _ := strings.Cut(n.Payload, " ")
				fn(id, action)
			}
		}()
		if ctx.Err() != nil {
			return
		}
		slog.Warn("events: change listener stopped; reconnecting", "err", err)
		select {
		case <-ctx.Done():
		case <-time.After(2 * time.Second):
		}
	}
}
