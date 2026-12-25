package events

// Managing the event-type vocabulary: administrators add types, rename, recolour, reorder and
// deactivate them. A code never changes once created (events refer to it); a type in use is never deleted, only
// deactivated, so the catalogue keeps meaning what it meant. Every change is recorded in event_type_changes.

import (
	"context"
	"encoding/json"
	"errors"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

// ReservedType is written by the detector application for every automatic detection: it may be renamed or
// recoloured but not deactivated or deleted.
const ReservedType = "AUTO"

var (
	typeCode        = regexp.MustCompile(`^[A-Z][A-Z0-9_]{0,15}$`)
	typeColor       = regexp.MustCompile(`^#[0-9a-fA-F]{6}$`)
	typeObservation = regexp.MustCompile(`^[a-z_]{0,40}$`)
)

var ErrTypeExists = errors.New("an event type with this code exists")

// ErrTypeInUse is returned when deleting a type that events refer to.
var ErrTypeInUse = errors.New("events use this type: deactivate it instead")

var ErrTypeNotFound = errors.New("event type not found")

// TypeChange is one recorded change to the vocabulary.
type TypeChange struct {
	Seq      int64           `json:"seq"`
	At       time.Time       `json:"at"`
	Actor    string          `json:"actor"`
	Action   string          `json:"action"`
	Code     string          `json:"code"`
	Document json.RawMessage `json:"document"`
}

// checkType trims and validates a type; the code is checked only when creating.
func checkType(t *Type, creating bool) error {
	t.Code = strings.ToUpper(strings.TrimSpace(t.Code))
	t.NameEN, t.NameID = strings.TrimSpace(t.NameEN), strings.TrimSpace(t.NameID)
	t.Color, t.Observation = strings.TrimSpace(t.Color), strings.TrimSpace(t.Observation)
	if creating && !typeCode.MatchString(t.Code) {
		return invalid("code must be 1 to 16 capital letters, digits or _, starting with a letter")
	}
	if t.NameEN == "" || utf8.RuneCountInString(t.NameEN) > 60 {
		return invalid("name_en is required, at most 60 characters")
	}
	if t.NameID == "" {
		t.NameID = t.NameEN
	}
	if utf8.RuneCountInString(t.NameID) > 60 {
		return invalid("name_id must be at most 60 characters")
	}
	if !typeColor.MatchString(t.Color) {
		return invalid("color must be #rrggbb")
	}
	t.Color = strings.ToLower(t.Color)
	if !typeObservation.MatchString(t.Observation) {
		return invalid("observation must be lower-case letters and _")
	}
	if t.Sort < 0 || t.Sort > 100000 {
		return invalid("sort must be 0 to 100000")
	}
	if t.Code == ReservedType && !t.Active {
		return invalid("%s is written by the detector for every automatic detection; it cannot be deactivated", ReservedType)
	}
	return nil
}

func recordType(ctx context.Context, tx pgx.Tx, actor, action, code string, doc any) error {
	b, _ := json.Marshal(doc)
	_, err := tx.Exec(ctx, `INSERT INTO event_type_changes (actor, action, code, document) VALUES ($1, $2, $3, $4)`, actor, action, code, b)
	return err
}

// CreateType adds a type; without a sort order it goes last.
func (s *Store) CreateType(ctx context.Context, actor string, t Type) (Type, error) {
	if t.Sort == 0 {
		if err := s.db.QueryRow(ctx, `SELECT coalesce(max(sort), 0) + 10 FROM event_types`).Scan(&t.Sort); err != nil {
			return t, err
		}
	}
	if err := checkType(&t, true); err != nil {
		return t, err
	}
	return t, pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `INSERT INTO event_types (code, name_en, name_id, color, observation, sort, active) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
			t.Code, t.NameEN, t.NameID, t.Color, t.Observation, t.Sort, t.Active)
		var pe *pgconn.PgError
		if errors.As(err, &pe) && pe.Code == "23505" {
			return ErrTypeExists
		}
		if err != nil {
			return err
		}
		return recordType(ctx, tx, actor, "create", t.Code, t)
	})
}

// UpdateType changes everything but the code.
func (s *Store) UpdateType(ctx context.Context, actor, code string, t Type) (Type, error) {
	t.Code = code
	if err := checkType(&t, false); err != nil {
		return t, err
	}
	return t, pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		tag, err := tx.Exec(ctx, `UPDATE event_types SET name_en = $2, name_id = $3, color = $4, observation = $5, sort = $6, active = $7 WHERE code = $1`,
			t.Code, t.NameEN, t.NameID, t.Color, t.Observation, t.Sort, t.Active)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			return ErrTypeNotFound
		}
		return recordType(ctx, tx, actor, "update", t.Code, t)
	})
}

// ReorderTypes sets the display order: the codes given come first, in that order; the rest keep theirs after.
func (s *Store) ReorderTypes(ctx context.Context, actor string, codes []string) ([]Type, error) {
	err := pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		seen := map[string]bool{}
		for i, c := range codes {
			if seen[c] {
				return invalid("code %s is listed twice", c)
			}
			seen[c] = true
			tag, err := tx.Exec(ctx, `UPDATE event_types SET sort = $2 WHERE code = $1`, c, (i+1)*10)
			if err != nil {
				return err
			}
			if tag.RowsAffected() == 0 {
				return invalid("unknown code %s", c)
			}
		}
		// The rest follow, keeping their relative order.
		if _, err := tx.Exec(ctx, `UPDATE event_types t SET sort = $2 + r.n * 10 FROM (
			SELECT code, row_number() OVER (ORDER BY sort, code) AS n FROM event_types WHERE NOT (code = ANY($1))) r
			WHERE t.code = r.code`, codes, len(codes)*10); err != nil {
			return err
		}
		return recordType(ctx, tx, actor, "reorder", "", map[string]any{"codes": codes})
	})
	if err != nil {
		return nil, err
	}
	return s.Types(ctx)
}

// DeleteType removes a type no event refers to (deleted events included: they can be restored).
func (s *Store) DeleteType(ctx context.Context, actor, code string) error {
	if code == ReservedType {
		return invalid("%s is written by the detector; it cannot be deleted", ReservedType)
	}
	return pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		var used bool
		if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM events WHERE type = $1)`, code).Scan(&used); err != nil {
			return err
		}
		if used {
			return ErrTypeInUse
		}
		tag, err := tx.Exec(ctx, `DELETE FROM event_types WHERE code = $1`, code)
		var pe *pgconn.PgError
		if errors.As(err, &pe) && pe.Code == "23503" { // referenced by an alert rule's history or a racing insert
			return ErrTypeInUse
		}
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			return ErrTypeNotFound
		}
		return recordType(ctx, tx, actor, "delete", code, map[string]any{})
	})
}

// TypeUsage counts the catalogue's events (not deleted) per type.
func (s *Store) TypeUsage(ctx context.Context) (map[string]int, error) {
	rows, err := s.db.Query(ctx, `SELECT type, count(*) FROM events WHERE deleted_at IS NULL GROUP BY type`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]int{}
	for rows.Next() {
		var c string
		var n int
		if err := rows.Scan(&c, &n); err != nil {
			return nil, err
		}
		out[c] = n
	}
	return out, rows.Err()
}

// TypeChanges returns the newest changes first.
func (s *Store) TypeChanges(ctx context.Context, limit int) ([]TypeChange, error) {
	rows, err := s.db.Query(ctx, `SELECT seq, at, actor, action, code, document FROM event_type_changes ORDER BY seq DESC LIMIT $1`, limit)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(r pgx.CollectableRow) (TypeChange, error) {
		var c TypeChange
		err := r.Scan(&c.Seq, &c.At, &c.Actor, &c.Action, &c.Code, &c.Document)
		return c, err
	})
}
