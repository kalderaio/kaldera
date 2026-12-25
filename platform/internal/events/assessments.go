package events

// Activity assessments and the volcano's alert level: reports over a period with frozen evidence, a
// four-eyes workflow, and the level's history, changed only by publishing.

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

// AssessmentTopic carries every assessment transition as a CloudEvent (id.kaldera.assessment.<transition>).
const AssessmentTopic = "assessment.v1"

// Levels are the alert levels I to IV, in order.
var Levels = []string{"normal", "waspada", "siaga", "awas"}

func validLevel(l string) bool {
	for _, x := range Levels {
		if x == l {
			return true
		}
	}
	return false
}

const (
	maxAssessmentText = 8000
	maxSpecialDays    = 31
	maxComment        = 2000
)

// Assessment is a report on one volcano over one period.
type Assessment struct {
	Name           string                 `json:"name"`
	ID             string                 `json:"id"`
	Volcano        string                 `json:"volcano"`
	Kind           string                 `json:"kind"`
	PeriodStart    time.Time              `json:"period_start"`
	PeriodEnd      time.Time              `json:"period_end"`
	TimeZone       string                 `json:"timezone"`
	Status         string                 `json:"status"`
	Version        int                    `json:"version"`
	Author         string                 `json:"author"`
	CreatedAt      time.Time              `json:"created_at"`
	UpdatedAt      time.Time              `json:"updated_at"`
	Text                                  // the bilingual text and the proposed level
	LevelBefore    *string                `json:"level_before"`
	Reviewer       string                 `json:"reviewer"`
	SelfPublished  bool                   `json:"self_published"`
	PublishedAt    *time.Time             `json:"published_at"`
	WithdrawnAt    *time.Time             `json:"withdrawn_at"`
	WithdrawReason string                 `json:"withdraw_reason"`
	Snapshot       json.RawMessage        `json:"snapshot,omitempty"`
	Transitions    []AssessmentTransition `json:"transitions,omitempty"`
}

// Text is what the authors write.
type Text struct {
	SummaryID         string  `json:"summary_id"`
	SummaryEN         string  `json:"summary_en"`
	InterpretationID  string  `json:"interpretation_id"`
	InterpretationEN  string  `json:"interpretation_en"`
	RecommendationsID string  `json:"recommendations_id"`
	RecommendationsEN string  `json:"recommendations_en"`
	Level             *string `json:"level"`
}

func (t *Text) check() error {
	for _, f := range []*string{&t.SummaryID, &t.SummaryEN, &t.InterpretationID, &t.InterpretationEN, &t.RecommendationsID, &t.RecommendationsEN} {
		*f = strings.TrimSpace(*f)
		if len(*f) > maxAssessmentText {
			return invalid("each text is at most %d characters", maxAssessmentText)
		}
	}
	if t.Level != nil && !validLevel(*t.Level) {
		return invalid("level must be normal, waspada, siaga or awas")
	}
	return nil
}

// AssessmentTransition is one step of a report's workflow.
type AssessmentTransition struct {
	Seq        int64     `json:"seq"`
	At         time.Time `json:"at"`
	Actor      string    `json:"actor"`
	Transition string    `json:"transition"`
	Comment    string    `json:"comment"`
}

// LevelChange is one entry of the alert level's history.
type LevelChange struct {
	ID           int64     `json:"id"`
	Volcano      string    `json:"volcano"`
	Level        string    `json:"level"`
	Previous     *string   `json:"previous"`
	At           time.Time `json:"at"`
	AssessmentID string    `json:"assessment_id"`
	By           string    `json:"by"`
}

var (
	ErrAssessmentNotFound = fmt.Errorf("%w: assessment not found", ErrNotFound)
	ErrAssessmentConflict = errors.New("the assessment was changed by someone else")
)

// ExistsError is a record that already exists: a daily or weekly report covering the period, or (with Msg) another.
type ExistsError struct{ ID, Msg string }

func (e *ExistsError) Error() string {
	if e.Msg != "" {
		return e.Msg
	}
	return "a report for this period already exists"
}

// AssessmentConflictError carries the current assessment when the caller's version is stale.
type AssessmentConflictError struct{ Current Assessment }

func (e *AssessmentConflictError) Error() string { return ErrAssessmentConflict.Error() }

// Period is the span a report covers: [start, end) in the volcano's zone.
func Period(v Volcano, kind, from, to string, now time.Time) (time.Time, time.Time, error) {
	day := func(s string) (time.Time, error) {
		d, err := time.ParseInLocation("2006-01-02", s, v.loc)
		if err != nil {
			return time.Time{}, invalid("dates are YYYY-MM-DD")
		}
		return d, nil
	}
	start, err := day(from)
	if err != nil {
		return start, start, err
	}
	var end time.Time
	switch kind {
	case "daily":
		end = start.AddDate(0, 0, 1)
	case "weekly":
		end = start.AddDate(0, 0, 7)
	case "special":
		last, err := day(to)
		if err != nil {
			return start, start, err
		}
		end = last.AddDate(0, 0, 1)
		if !end.After(start) {
			return start, end, invalid("the period ends before it starts")
		}
		if end.Sub(start) > maxSpecialDays*24*time.Hour+time.Hour { // an hour of slack for a change of offset
			return start, end, invalid("a special report covers at most %d days", maxSpecialDays)
		}
	default:
		return start, start, invalid("kind must be daily, weekly or special")
	}
	if !start.Before(now) {
		return start, end, invalid("the period has not started yet")
	}
	return start.UTC(), end.UTC(), nil
}

const assessmentCols = `id, volcano, kind, period_start, period_end, timezone, status, version, author, created_at, updated_at,
	summary_id, summary_en, interpretation_id, interpretation_en, recommendations_id, recommendations_en, level,
	level_before, reviewer, self_published, published_at, withdrawn_at, withdraw_reason`

func scanAssessment(r pgx.Row, withSnapshot bool) (Assessment, error) {
	var a Assessment
	var id uuid.UUID
	dest := []any{&id, &a.Volcano, &a.Kind, &a.PeriodStart, &a.PeriodEnd, &a.TimeZone, &a.Status, &a.Version, &a.Author, &a.CreatedAt,
		&a.UpdatedAt, &a.SummaryID, &a.SummaryEN, &a.InterpretationID, &a.InterpretationEN, &a.RecommendationsID,
		&a.RecommendationsEN, &a.Level, &a.LevelBefore, &a.Reviewer, &a.SelfPublished, &a.PublishedAt, &a.WithdrawnAt,
		&a.WithdrawReason}
	if withSnapshot {
		dest = append(dest, &a.Snapshot)
	}
	if err := r.Scan(dest...); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return a, ErrAssessmentNotFound
		}
		return a, err
	}
	a.ID = id.String()
	a.Name = assessmentName(a.ID)
	a.PeriodStart, a.PeriodEnd, a.CreatedAt, a.UpdatedAt = a.PeriodStart.UTC(), a.PeriodEnd.UTC(), a.CreatedAt.UTC(), a.UpdatedAt.UTC()
	return a, nil
}

// CreateAssessment starts a draft over the period, with the evidence computed now.
func (s *Store) CreateAssessment(ctx context.Context, v Volcano, kind string, start, end time.Time, author string, now time.Time) (Assessment, error) {
	snap, err := s.ComputeSnapshot(ctx, v, kind, start, end, now)
	if err != nil {
		return Assessment{}, err
	}
	doc, err := json.Marshal(snap)
	if err != nil {
		return Assessment{}, err
	}
	id := uuid.NewString()
	err = pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `INSERT INTO assessments (id, volcano, kind, period_start, period_end, timezone, status,
			author, created_at, updated_at, snapshot) VALUES ($1, $2, $3, $4, $5, $9, 'draft', $6, $7, $7, $8)`,
			id, v.ID, kind, start, end, author, now, doc, v.TimeZone); err != nil {
			var pe *pgconn.PgError
			if errors.As(err, &pe) && pe.Code == "23505" {
				var existing uuid.UUID
				if e := s.db.QueryRow(ctx, `SELECT id FROM assessments WHERE volcano = $1 AND kind = $2 AND period_start = $3
					AND status <> 'withdrawn'`, v.ID, kind, start).Scan(&existing); e == nil {
					return &ExistsError{ID: existing.String()}
				}
			}
			return err
		}
		return recordAssessment(ctx, tx, id, "create", author, "")
	})
	if err != nil {
		return Assessment{}, err
	}
	return s.Assessment(ctx, id, true)
}

// recordAssessment records a transition (the history and Kafka's outbox) and tells the change stream.
func recordAssessment(ctx context.Context, tx pgx.Tx, id, what, actor, comment string) error {
	a, err := scanAssessment(tx.QueryRow(ctx, `SELECT `+assessmentCols+` FROM assessments WHERE id = $1`, id), false)
	if err != nil {
		return err
	}
	doc, _ := json.Marshal(a)
	if _, err := tx.Exec(ctx, `INSERT INTO assessment_transitions (assessment_id, transition, actor, comment, document)
		VALUES ($1, $2, $3, $4, $5)`, id, what, actor, comment, doc); err != nil {
		return err
	}
	_, err = tx.Exec(ctx, `SELECT pg_notify($1, $2)`, notifyChannel, "assessment:"+id+" "+what)
	return err
}

// Assessment reads one report; with detail, its snapshot and its transitions too. A report not yet published shows
// the level in force now as its level_before.
func (s *Store) Assessment(ctx context.Context, id string, detail bool) (Assessment, error) {
	if _, err := uuid.Parse(id); err != nil {
		return Assessment{}, ErrAssessmentNotFound
	}
	cols := assessmentCols
	if detail {
		cols += ", snapshot"
	}
	a, err := scanAssessment(s.db.QueryRow(ctx, `SELECT `+cols+` FROM assessments WHERE id = $1`, id), detail)
	if err != nil {
		return a, err
	}
	if err := s.fillLevelBefore(ctx, []*Assessment{&a}); err != nil {
		return a, err
	}
	if detail {
		rows, err := s.db.Query(ctx, `SELECT seq, at, actor, transition, comment FROM assessment_transitions
			WHERE assessment_id = $1 ORDER BY seq`, id)
		if err != nil {
			return a, err
		}
		a.Transitions, err = pgx.CollectRows(rows, func(r pgx.CollectableRow) (AssessmentTransition, error) {
			var t AssessmentTransition
			err := r.Scan(&t.Seq, &t.At, &t.Actor, &t.Transition, &t.Comment)
			t.At = t.At.UTC()
			return t, err
		})
		if err != nil {
			return a, err
		}
	}
	return a, nil
}

func (s *Store) fillLevelBefore(ctx context.Context, as []*Assessment) error {
	current := map[string]*string{}
	for _, a := range as {
		if a.Status == "published" || a.Status == "withdrawn" {
			continue
		}
		l, ok := current[a.Volcano]
		if !ok {
			c, err := s.CurrentLevel(ctx, a.Volcano)
			if err != nil {
				return err
			}
			if c != nil {
				l = &c.Level
			}
			current[a.Volcano] = l
		}
		a.LevelBefore = l
	}
	return nil
}

// AssessmentQuery filters the list.
type AssessmentQuery struct {
	Volcano, Kind, Status string
	Start, End            *time.Time // periods overlapping [Start, End)
	Limit, Offset         int
}

// Assessments lists reports, newest period first, with the number matching.
func (s *Store) Assessments(ctx context.Context, q AssessmentQuery) ([]Assessment, int, error) {
	where := []string{"volcano = $1"}
	args := []any{q.Volcano}
	add := func(cond string, v any) {
		args = append(args, v)
		where = append(where, fmt.Sprintf(cond, len(args)))
	}
	if q.Kind != "" {
		add("kind = $%d", q.Kind)
	}
	if q.Status != "" {
		add("status = ANY($%d)", strings.Split(q.Status, ","))
	}
	if q.Start != nil {
		add("period_end > $%d", *q.Start)
	}
	if q.End != nil {
		add("period_start < $%d", *q.End)
	}
	w := strings.Join(where, " AND ")
	var total int
	if err := s.db.QueryRow(ctx, `SELECT count(*) FROM assessments WHERE `+w, args...).Scan(&total); err != nil {
		return nil, 0, err
	}
	args = append(args, q.Limit, q.Offset)
	rows, err := s.db.Query(ctx, fmt.Sprintf(`SELECT %s FROM assessments WHERE %s ORDER BY period_start DESC, created_at DESC
		LIMIT $%d OFFSET $%d`, assessmentCols, w, len(args)-1, len(args)), args...)
	if err != nil {
		return nil, 0, err
	}
	out, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (Assessment, error) { return scanAssessment(r, false) })
	if err != nil {
		return nil, 0, err
	}
	ptrs := make([]*Assessment, len(out))
	for i := range out {
		ptrs[i] = &out[i]
	}
	return out, total, s.fillLevelBefore(ctx, ptrs)
}

// changeAssessment locks a report, checks the caller's version, applies fn and records the transition.
func (s *Store) changeAssessment(ctx context.Context, id string, ifVersion int, what, actor, comment string,
	fn func(tx pgx.Tx, cur Assessment) error) (Assessment, error) {
	if _, err := uuid.Parse(id); err != nil {
		return Assessment{}, ErrAssessmentNotFound
	}
	err := pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		cur, err := scanAssessment(tx.QueryRow(ctx, `SELECT `+assessmentCols+` FROM assessments WHERE id = $1 FOR UPDATE`, id), false)
		if err != nil {
			return err
		}
		if cur.Version != ifVersion {
			if err := s.fillLevelBefore(ctx, []*Assessment{&cur}); err != nil {
				return err
			}
			return &AssessmentConflictError{Current: cur}
		}
		if err := fn(tx, cur); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE assessments SET version = version + 1, updated_at = now() WHERE id = $1`, id); err != nil {
			return err
		}
		return recordAssessment(ctx, tx, id, what, actor, comment)
	})
	if err != nil {
		return Assessment{}, err
	}
	return s.Assessment(ctx, id, true)
}

func needDraft(cur Assessment) error {
	if cur.Status != "draft" {
		return invalid("only a draft can be changed; this report is %s", cur.Status)
	}
	return nil
}

// UpdateAssessmentText saves a draft's text and proposed level.
func (s *Store) UpdateAssessmentText(ctx context.Context, id string, ifVersion int, t Text, actor string) (Assessment, error) {
	if err := t.check(); err != nil {
		return Assessment{}, err
	}
	return s.changeAssessment(ctx, id, ifVersion, "update", actor, "", func(tx pgx.Tx, cur Assessment) error {
		if err := needDraft(cur); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, `UPDATE assessments SET summary_id = $2, summary_en = $3, interpretation_id = $4,
			interpretation_en = $5, recommendations_id = $6, recommendations_en = $7, level = $8 WHERE id = $1`,
			id, t.SummaryID, t.SummaryEN, t.InterpretationID, t.InterpretationEN, t.RecommendationsID, t.RecommendationsEN, t.Level)
		return err
	})
}

// RefreshAssessment recomputes a draft's evidence.
func (s *Store) RefreshAssessment(ctx context.Context, v Volcano, id string, ifVersion int, actor string, now time.Time) (Assessment, error) {
	return s.changeAssessment(ctx, id, ifVersion, "refresh", actor, "", func(tx pgx.Tx, cur Assessment) error {
		if err := needDraft(cur); err != nil {
			return err
		}
		snap, err := s.ComputeSnapshot(ctx, v, cur.Kind, cur.PeriodStart, cur.PeriodEnd, now)
		if err != nil {
			return err
		}
		doc, err := json.Marshal(snap)
		if err != nil {
			return err
		}
		_, err = tx.Exec(ctx, `UPDATE assessments SET snapshot = $2 WHERE id = $1`, id, doc)
		return err
	})
}

// Actor is who moves a report through its workflow, and what they may do.
type Actor struct {
	Subject string
	// Reviewer returns, publishes and withdraws; PublishOwn also publishes the actor's own report.
	Reviewer   bool
	PublishOwn bool
}

// MoveAssessment applies a workflow transition: submit, return, publish or withdraw.
func (s *Store) MoveAssessment(ctx context.Context, id string, ifVersion int, what string, by Actor, comment string, now time.Time) (Assessment, error) {
	comment = strings.TrimSpace(comment)
	if len(comment) > maxComment {
		return Assessment{}, invalid("a comment is at most %d characters", maxComment)
	}
	if (what == "return" || what == "withdraw") && comment == "" {
		return Assessment{}, invalid("say why: %s needs a comment", what)
	}
	if what != "submit" && !by.Reviewer {
		return Assessment{}, fmt.Errorf("%w: %s needs the reviewer role", errForbidden, what)
	}
	return s.changeAssessment(ctx, id, ifVersion, what, by.Subject, comment, func(tx pgx.Tx, cur Assessment) error {
		switch what {
		case "submit":
			if err := needDraft(cur); err != nil {
				return err
			}
			if cur.SummaryID == "" && cur.SummaryEN == "" {
				return invalid("write the summary (in either language) before submitting")
			}
			_, err := tx.Exec(ctx, `UPDATE assessments SET status = 'in_review' WHERE id = $1`, id)
			return err
		case "return":
			if cur.Status != "in_review" {
				return invalid("only a report in review can be returned; this one is %s", cur.Status)
			}
			_, err := tx.Exec(ctx, `UPDATE assessments SET status = 'draft' WHERE id = $1`, id)
			return err
		case "publish":
			return s.publish(ctx, tx, cur, by, now)
		case "withdraw":
			if cur.Status != "published" {
				return invalid("only a published report can be withdrawn; this one is %s", cur.Status)
			}
			_, err := tx.Exec(ctx, `UPDATE assessments SET status = 'withdrawn', withdrawn_at = $2, withdraw_reason = $3
				WHERE id = $1`, id, now, comment)
			return err
		}
		return invalid("unknown transition %q", what)
	})
}

// publish freezes a report and, when it proposes a different level, records the level change with it.
func (s *Store) publish(ctx context.Context, tx pgx.Tx, cur Assessment, by Actor, now time.Time) error {
	if cur.Status != "in_review" {
		return invalid("only a report in review can be published; this one is %s", cur.Status)
	}
	self := cur.Author == by.Subject
	if self && !by.PublishOwn {
		return fmt.Errorf("%w: a report is published by someone other than its author", errForbidden)
	}
	// The level is read under the volcano's lock, so two reports published at once cannot both change it.
	if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtext('level:' || $1))`, cur.Volcano); err != nil {
		return err
	}
	var before *string
	var lvl string
	switch err := tx.QueryRow(ctx, `SELECT level FROM activity_levels WHERE volcano = $1 ORDER BY at DESC, id DESC LIMIT 1`,
		cur.Volcano).Scan(&lvl); {
	case err == nil:
		before = &lvl
	case !errors.Is(err, pgx.ErrNoRows):
		return err
	}
	changes := cur.Level != nil && (before == nil || *before != *cur.Level)
	if changes && ((cur.InterpretationID == "" && cur.InterpretationEN == "") || (cur.RecommendationsID == "" && cur.RecommendationsEN == "")) {
		return invalid("a level change needs the interpretation and the recommendations, in at least one language")
	}
	if _, err := tx.Exec(ctx, `UPDATE assessments SET status = 'published', published_at = $2, reviewer = $3,
		self_published = $4, level_before = $5 WHERE id = $1`, cur.ID, now, by.Subject, self, before); err != nil {
		return err
	}
	if !changes {
		return nil
	}
	var levelID int64
	if err := tx.QueryRow(ctx, `INSERT INTO activity_levels (volcano, level, previous, at, assessment_id, decided_by)
		VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`, cur.Volcano, *cur.Level, before, now, cur.ID, by.Subject).Scan(&levelID); err != nil {
		return err
	}
	_, err := tx.Exec(ctx, `SELECT pg_notify($1, $2)`, notifyChannel, fmt.Sprintf("level:%d change", levelID))
	return err
}

const levelCols = `id, volcano, level, previous, at, assessment_id, decided_by`

func scanLevel(r pgx.Row) (LevelChange, error) {
	var l LevelChange
	var aid uuid.UUID
	err := r.Scan(&l.ID, &l.Volcano, &l.Level, &l.Previous, &l.At, &aid, &l.By)
	l.AssessmentID, l.At = aid.String(), l.At.UTC()
	return l, err
}

// CurrentLevel is the level in force, or nil when none was ever published.
func (s *Store) CurrentLevel(ctx context.Context, volcano string) (*LevelChange, error) {
	l, err := scanLevel(s.db.QueryRow(ctx, `SELECT `+levelCols+` FROM activity_levels WHERE volcano = $1
		ORDER BY at DESC, id DESC LIMIT 1`, volcano))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &l, nil
}

// LevelHistory lists the level's changes, newest first.
func (s *Store) LevelHistory(ctx context.Context, volcano string, limit int) ([]LevelChange, error) {
	rows, err := s.db.Query(ctx, `SELECT `+levelCols+` FROM activity_levels WHERE volcano = $1 ORDER BY at DESC, id DESC
		LIMIT $2`, volcano, limit)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(r pgx.CollectableRow) (LevelChange, error) { return scanLevel(r) })
}

func (s *Store) levelByID(ctx context.Context, id string) (LevelChange, error) {
	return scanLevel(s.db.QueryRow(ctx, `SELECT `+levelCols+` FROM activity_levels WHERE id = $1`, id))
}
