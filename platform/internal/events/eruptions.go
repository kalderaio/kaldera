package events

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// Eruptions: when each began and ended, as a person declared it. A critical activity alert only proposes one.

// proposalFor is how long after it started a critical alert still proposes an eruption.
const proposalFor = 12 * time.Hour

const maxEruptionNote = 2000

// ErrEruptionConflict is returned for a stale version.
var ErrEruptionConflict = errors.New("the eruption changed since you read it")

// Eruption is one declared eruption; EndedAt is nil while it goes on.
type Eruption struct {
	Name        string               `json:"name"`
	ID          string               `json:"id"`
	Volcano     string               `json:"volcano"`
	Status      string               `json:"status"` // declared or withdrawn
	Version     int                  `json:"version"`
	BeganAt     time.Time            `json:"began_at"`
	EndedAt     *time.Time           `json:"ended_at"`
	Note        string               `json:"note"`
	AlertID     *string              `json:"alert_id"`
	BeganBy     string               `json:"began_by"`
	EndedBy     string               `json:"ended_by"`
	CreatedAt   time.Time            `json:"created_at"`
	UpdatedAt   time.Time            `json:"updated_at"`
	Transitions []EruptionTransition `json:"transitions,omitempty"`
}

// EruptionTransition is one step of an eruption's record.
type EruptionTransition struct {
	At         time.Time `json:"at"`
	Transition string    `json:"transition"`
	Actor      string    `json:"actor"`
	Comment    string    `json:"comment"`
}

// EruptionInput is what a person says about an eruption. EndedAt nil means it goes on.
type EruptionInput struct {
	BeganAt time.Time  `json:"began_at"`
	EndedAt *time.Time `json:"ended_at"`
	Note    string     `json:"note"`
}

func (in *EruptionInput) check(now time.Time) error {
	in.Note = strings.TrimSpace(in.Note)
	limit := now.Add(time.Minute) // a browser's clock may be a little ahead
	switch {
	case in.BeganAt.IsZero():
		return invalid("began_at is required")
	case in.BeganAt.After(limit):
		return invalid("began_at is in the future")
	case in.EndedAt != nil && !in.EndedAt.After(in.BeganAt):
		return invalid("ended_at must be after began_at")
	case in.EndedAt != nil && in.EndedAt.After(limit):
		return invalid("ended_at is in the future")
	case len([]rune(in.Note)) > maxEruptionNote:
		return invalid("note is longer than %d characters", maxEruptionNote)
	}
	return nil
}

// EruptionConflictError carries the current record of a stale change.
type EruptionConflictError struct{ Current Eruption }

func (e *EruptionConflictError) Error() string { return ErrEruptionConflict.Error() }

const eruptionCols = `id, volcano, status, version, began_at, ended_at, note, alert_id, began_by, ended_by, created_at, updated_at`

func scanEruption(r pgx.Row) (Eruption, error) {
	var e Eruption
	var id uuid.UUID
	var alert *uuid.UUID
	err := r.Scan(&id, &e.Volcano, &e.Status, &e.Version, &e.BeganAt, &e.EndedAt, &e.Note, &alert, &e.BeganBy, &e.EndedBy, &e.CreatedAt, &e.UpdatedAt)
	if err != nil {
		return e, err
	}
	e.ID = id.String()
	e.Name = eruptionName(e.ID)
	e.BeganAt = e.BeganAt.UTC()
	if e.EndedAt != nil {
		t := e.EndedAt.UTC()
		e.EndedAt = &t
	}
	if alert != nil {
		s := alert.String()
		e.AlertID = &s
	}
	return e, nil
}

func getEruption(ctx context.Context, q querier, id string, lock bool) (Eruption, error) {
	if _, err := uuid.Parse(id); err != nil {
		return Eruption{}, ErrNotFound
	}
	sql := `SELECT ` + eruptionCols + ` FROM eruptions WHERE id = $1`
	if lock {
		sql += ` FOR UPDATE`
	}
	e, err := scanEruption(q.QueryRow(ctx, sql, id))
	if errors.Is(err, pgx.ErrNoRows) {
		return e, ErrNotFound
	}
	return e, err
}

func recordEruption(ctx context.Context, tx pgx.Tx, id, what, actor, comment string) (Eruption, error) {
	e, err := getEruption(ctx, tx, id, false)
	if err != nil {
		return e, err
	}
	doc, err := json.Marshal(e)
	if err != nil {
		return e, err
	}
	if _, err := tx.Exec(ctx, `INSERT INTO eruption_transitions (eruption_id, transition, actor, comment, document)
		VALUES ($1, $2, $3, $4, $5)`, id, what, actor, comment, doc); err != nil {
		return e, err
	}
	_, err = tx.Exec(ctx, `SELECT pg_notify($1, $2)`, notifyChannel, "eruption:"+id+" "+what)
	return e, err
}

// alone refuses a period that overlaps another eruption of the volcano. It holds the volcano's lock until the
// transaction ends, so two people declaring at once get one eruption.
func alone(ctx context.Context, tx pgx.Tx, volcano, except string, in EruptionInput) error {
	if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtextextended('eruptions:' || $1, 0))`, volcano); err != nil {
		return err
	}
	var id uuid.UUID
	var ongoing bool
	err := tx.QueryRow(ctx, `SELECT id, ended_at IS NULL FROM eruptions
		WHERE volcano = $1 AND status = 'declared' AND ($2 = '' OR id::text <> $2)
		AND tstzrange(began_at, ended_at) && tstzrange($3, $4) ORDER BY began_at DESC LIMIT 1`,
		volcano, except, in.BeganAt, in.EndedAt).Scan(&id, &ongoing)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	msg := "another eruption is already recorded in this period"
	if ongoing {
		msg = "an eruption is already declared"
	}
	return &ExistsError{ID: id.String(), Msg: msg}
}

// DeclareEruption records that an eruption began. alertID is the alert that proposed it, or "".
func (s *Store) DeclareEruption(ctx context.Context, volcano string, in EruptionInput, alertID, actor string, now time.Time) (Eruption, error) {
	var out Eruption
	if err := in.check(now); err != nil {
		return out, err
	}
	err := s.inTx(ctx, func(tx pgx.Tx) error {
		if alertID != "" {
			a, err := getAlert(ctx, tx, alertID)
			if errors.Is(err, ErrNotFound) || err == nil && a.Volcano != volcano {
				return invalid("alert_id is not an alert of this volcano")
			}
			if err != nil {
				return err
			}
		}
		if err := alone(ctx, tx, volcano, "", in); err != nil {
			return err
		}
		id, endedBy := uuid.New(), ""
		if in.EndedAt != nil {
			endedBy = actor
		}
		if _, err := tx.Exec(ctx, `INSERT INTO eruptions (id, volcano, began_at, ended_at, note, alert_id, began_by, ended_by)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`, id, volcano, in.BeganAt, in.EndedAt, in.Note, nullUUID(alertID), actor, endedBy); err != nil {
			return err
		}
		var err error
		out, err = recordEruption(ctx, tx, id.String(), "declare", actor, in.Note)
		return err
	})
	return out, err
}

func (s *Store) changeEruption(ctx context.Context, id string, ifVersion int, fn func(tx pgx.Tx, cur Eruption) (what, comment string, err error), actor string) (Eruption, error) {
	var out Eruption
	err := s.inTx(ctx, func(tx pgx.Tx) error {
		cur, err := getEruption(ctx, tx, id, true)
		if err != nil {
			return err
		}
		if cur.Version != ifVersion {
			return &EruptionConflictError{Current: cur}
		}
		if cur.Status == "withdrawn" {
			return invalid("a withdrawn eruption cannot be changed")
		}
		what, comment, err := fn(tx, cur)
		if err != nil {
			return err
		}
		out, err = recordEruption(ctx, tx, id, what, actor, comment)
		return err
	})
	return out, err
}

// UpdateEruption corrects an eruption, ends it (ended_at set) or resumes it (ended_at cleared).
func (s *Store) UpdateEruption(ctx context.Context, id string, ifVersion int, in EruptionInput, actor string, now time.Time) (Eruption, error) {
	if err := in.check(now); err != nil {
		return Eruption{}, err
	}
	return s.changeEruption(ctx, id, ifVersion, func(tx pgx.Tx, cur Eruption) (string, string, error) {
		if err := alone(ctx, tx, cur.Volcano, id, in); err != nil {
			return "", "", err
		}
		what, endedBy := "correct", cur.EndedBy
		switch {
		case cur.EndedAt == nil && in.EndedAt != nil:
			what, endedBy = "end", actor
		case cur.EndedAt != nil && in.EndedAt == nil:
			what, endedBy = "resume", ""
		}
		_, err := tx.Exec(ctx, `UPDATE eruptions SET began_at = $2, ended_at = $3, note = $4, ended_by = $5,
			version = version + 1, updated_at = now() WHERE id = $1`, id, in.BeganAt, in.EndedAt, in.Note, endedBy)
		return what, in.Note, err
	}, actor)
}

// WithdrawEruption takes back an eruption declared by mistake; the record stays, with the reason.
func (s *Store) WithdrawEruption(ctx context.Context, id string, ifVersion int, reason, actor string) (Eruption, error) {
	reason = strings.TrimSpace(reason)
	if reason == "" || len([]rune(reason)) > maxEruptionNote {
		return Eruption{}, invalid("reason must be 1 to %d characters", maxEruptionNote)
	}
	return s.changeEruption(ctx, id, ifVersion, func(tx pgx.Tx, _ Eruption) (string, string, error) {
		_, err := tx.Exec(ctx, `UPDATE eruptions SET status = 'withdrawn', version = version + 1, updated_at = now() WHERE id = $1`, id)
		return "withdraw", reason, err
	}, actor)
}

// Eruptions lists a volcano's eruptions with their history, newest first, withdrawn ones included.
func (s *Store) Eruptions(ctx context.Context, volcano string, limit int) ([]Eruption, error) {
	rows, err := s.db.Query(ctx, `SELECT `+eruptionCols+` FROM eruptions WHERE volcano = $1
		ORDER BY began_at DESC, created_at DESC LIMIT $2`, volcano, limit)
	if err != nil {
		return nil, err
	}
	es, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (Eruption, error) { return scanEruption(r) })
	if err != nil || len(es) == 0 {
		return []Eruption{}, err
	}
	at, ids := map[string]int{}, make([]string, len(es))
	for i, e := range es {
		at[e.ID], ids[i] = i, e.ID
	}
	rows, err = s.db.Query(ctx, `SELECT eruption_id::text, at, transition, actor, comment FROM eruption_transitions
		WHERE eruption_id = ANY($1::uuid[]) ORDER BY seq`, ids)
	if err != nil {
		return nil, err
	}
	var id string
	var t EruptionTransition
	_, err = pgx.ForEachRow(rows, []any{&id, &t.At, &t.Transition, &t.Actor, &t.Comment}, func() error {
		e := &es[at[id]]
		t.At = t.At.UTC()
		e.Transitions = append(e.Transitions, t)
		return nil
	})
	return es, err
}

// CurrentEruption is the eruption going on, or nil.
func (s *Store) CurrentEruption(ctx context.Context, volcano string) (*Eruption, error) {
	e, err := scanEruption(s.db.QueryRow(ctx, `SELECT `+eruptionCols+` FROM eruptions
		WHERE volcano = $1 AND status = 'declared' AND ended_at IS NULL`, volcano))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &e, nil
}

// EruptionProposals are the critical alerts of the last hours that nobody has answered: none while an eruption is
// declared, and none that a past eruption already covers.
func (s *Store) EruptionProposals(ctx context.Context, volcano string, now time.Time) ([]Alert, error) {
	rows, err := s.db.Query(ctx, `SELECT `+alertCols+` FROM alerts a
		WHERE volcano = $1 AND severity = 'critical' AND (state = 'firing' OR started_at > $2)
		AND NOT EXISTS (SELECT 1 FROM eruption_dismissals d WHERE d.alert_id = a.id)
		AND NOT EXISTS (SELECT 1 FROM eruptions e WHERE e.volcano = a.volcano
			AND (e.alert_id = a.id OR e.status = 'declared' AND (e.ended_at IS NULL OR a.started_at <= e.ended_at)))
		ORDER BY started_at DESC LIMIT 20`, volcano, now.Add(-proposalFor))
	if err != nil {
		return nil, err
	}
	as, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (Alert, error) { return scanAlert(r) })
	if as == nil {
		as = []Alert{}
	}
	return as, err
}

// DismissProposal records that a person looked at an alert and it is not an eruption; dismissing twice keeps the first.
func (s *Store) DismissProposal(ctx context.Context, alertID, actor string) error {
	return s.inTx(ctx, func(tx pgx.Tx) error {
		if _, err := getAlert(ctx, tx, alertID); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `INSERT INTO eruption_dismissals (alert_id, actor) VALUES ($1, $2) ON CONFLICT DO NOTHING`, alertID, actor); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, `SELECT pg_notify($1, $2)`, notifyChannel, fmt.Sprintf("alert:%s dismissed", alertID))
		return err
	})
}
