package events

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// Topic carries the main catalogue's changes: the input for alerting, bulletins and federation.
const Topic = "event.catalog.v1"

// CloudEvent is one published change, CloudEvents 1.0 structured JSON. Data is the event after the change.
type CloudEvent struct {
	SpecVersion     string          `json:"specversion"`
	ID              string          `json:"id"`
	Source          string          `json:"source"`
	Type            string          `json:"type"`
	Subject         string          `json:"subject"`
	Time            time.Time       `json:"time"`
	DataContentType string          `json:"datacontenttype"`
	Region          string          `json:"kalderaregion"`
	Sequence        int64           `json:"kalderasequence"`
	Actor           string          `json:"kalderaactor"`
	Data            json.RawMessage `json:"data"`
}

// Sink publishes changes to a topic in order; it returns nil only when all are durable.
type Sink interface {
	Publish(ctx context.Context, topic string, evs []CloudEvent) error
}

// revisionCatalogue is the catalogue a revision's event belongs to; revisions written before catalogues are main's.
func revisionCatalogue(r Revision) string {
	var d struct {
		Catalogue string `json:"catalogue"`
	}
	if json.Unmarshal(r.Document, &d) != nil || d.Catalogue == "" {
		return Main
	}
	return d.Catalogue
}

func ToCloudEvent(r Revision, region string) CloudEvent {
	return CloudEvent{SpecVersion: "1.0", ID: fmt.Sprintf("%s-events-%d", region, r.Seq), Source: "kaldera/" + region + "/events",
		Type: "id.kaldera.event." + r.Action, Subject: r.EventID, Time: r.At.UTC(), DataContentType: "application/json",
		Region: region, Sequence: r.Seq, Actor: r.Actor, Data: r.Document}
}

// RunOutbox publishes every revision to sink exactly in order, from where the previous publisher stopped. Among the
// replicas only the holder of an advisory lock publishes; the others wait to take over. wake shortens the wait
// after a local change; without it the outbox is polled every two seconds.
func (s *Store) RunOutbox(ctx context.Context, sink Sink, region string, wake <-chan struct{}) {
	for ctx.Err() == nil {
		err := s.leadOutbox(ctx, sink, region, wake)
		if ctx.Err() != nil {
			return
		}
		if err != nil {
			slog.Warn("events: outbox publisher stopped; retrying", "err", err)
		}
		select {
		case <-ctx.Done():
		case <-time.After(5 * time.Second):
		}
	}
}

// OutboxDelay is how old a revision must be before it is published (see publishBatch). Tests set it to 0.
var OutboxDelay = 3 * time.Second

func (s *Store) outboxDelay() time.Duration { return OutboxDelay }

func (s *Store) leadOutbox(ctx context.Context, sink Sink, region string, wake <-chan struct{}) error {
	c, err := s.db.Acquire(ctx)
	if err != nil {
		return err
	}
	defer c.Release()
	var got bool
	if err := c.QueryRow(ctx, `SELECT pg_try_advisory_lock($1)`, lockKeyOutbox).Scan(&got); err != nil {
		return err
	}
	if !got {
		return nil // try again later; someone else is the publisher
	}
	defer c.Exec(context.Background(), `SELECT pg_advisory_unlock($1)`, lockKeyOutbox) //nolint:errcheck // the session ends anyway
	slog.Info("events: publishing catalogue changes", "topic", Topic)
	tick := time.NewTicker(2 * time.Second)
	defer tick.Stop()
	for {
		n, err := s.publishBatch(ctx, c.Conn(), sink, region)
		if err != nil {
			return err
		}
		m, err := s.publishAlerts(ctx, c.Conn(), sink, region)
		if err != nil {
			return err
		}
		k, err := s.publishAssessments(ctx, c.Conn(), sink, region)
		if err != nil {
			return err
		}
		if n+m+k > 0 {
			continue // there may be more
		}
		select {
		case <-ctx.Done():
			return nil
		case <-wake:
		case <-tick.C:
		}
	}
}

func (s *Store) publishBatch(ctx context.Context, c *pgx.Conn, sink Sink, region string) (int, error) {
	var cursor int64
	err := c.QueryRow(ctx, `SELECT seq FROM outbox_cursor WHERE name = 'kafka'`).Scan(&cursor)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return 0, err
	}
	// Identity values are taken when a row is inserted, not when its transaction commits, so a later number can
	// become visible first. Revisions younger than a few seconds wait, so an earlier one still committing is not
	// skipped. Catalogue transactions take milliseconds.
	rows, err := c.Query(ctx, `SELECT seq, event_id, version, at, actor, action, document FROM event_revisions
		WHERE seq > $1 AND at < now() - make_interval(secs => $2) ORDER BY seq LIMIT 500`, cursor, s.outboxDelay().Seconds())
	if err != nil {
		return 0, err
	}
	revs, err := pgx.CollectRows(rows, scanRevision)
	if err != nil || len(revs) == 0 {
		return 0, err
	}
	evs := make([]CloudEvent, 0, len(revs))
	for _, r := range revs {
		if revisionCatalogue(r) == Main {
			evs = append(evs, ToCloudEvent(r, region))
		}
	}
	if len(evs) > 0 {
		if err := sink.Publish(ctx, Topic, evs); err != nil {
			return 0, err
		}
	}
	_, err = c.Exec(ctx, `INSERT INTO outbox_cursor (name, seq) VALUES ('kafka', $1)
		ON CONFLICT (name) DO UPDATE SET seq = EXCLUDED.seq`, revs[len(revs)-1].Seq)
	return len(revs), err
}

// publishAlerts publishes alert transitions to AlertTopic, in order, as publishBatch does for revisions.
func (s *Store) publishAlerts(ctx context.Context, c *pgx.Conn, sink Sink, region string) (int, error) {
	var cursor int64
	err := c.QueryRow(ctx, `SELECT seq FROM outbox_cursor WHERE name = 'kafka-alerts'`).Scan(&cursor)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return 0, err
	}
	rows, err := c.Query(ctx, `SELECT seq, alert_id, at, transition, actor, document FROM alert_transitions
		WHERE seq > $1 AND at < now() - make_interval(secs => $2) ORDER BY seq LIMIT 500`, cursor, s.outboxDelay().Seconds())
	if err != nil {
		return 0, err
	}
	type tr struct {
		seq         int64
		id          string
		at          time.Time
		what, actor string
		doc         json.RawMessage
	}
	trs, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (tr, error) {
		var t tr
		var id uuid.UUID
		err := r.Scan(&t.seq, &id, &t.at, &t.what, &t.actor, &t.doc)
		t.id = id.String()
		return t, err
	})
	if err != nil || len(trs) == 0 {
		return 0, err
	}
	evs := make([]CloudEvent, len(trs))
	for i, t := range trs {
		evs[i] = CloudEvent{SpecVersion: "1.0", ID: fmt.Sprintf("%s-alerts-%d", region, t.seq), Source: "kaldera/" + region + "/events",
			Type: "id.kaldera.alert." + t.what, Subject: t.id, Time: t.at.UTC(), DataContentType: "application/json",
			Region: region, Sequence: t.seq, Actor: t.actor, Data: t.doc}
	}
	if err := sink.Publish(ctx, AlertTopic, evs); err != nil {
		return 0, err
	}
	_, err = c.Exec(ctx, `INSERT INTO outbox_cursor (name, seq) VALUES ('kafka-alerts', $1)
		ON CONFLICT (name) DO UPDATE SET seq = EXCLUDED.seq`, trs[len(trs)-1].seq)
	return len(trs), err
}

// publishAssessments publishes assessment transitions to AssessmentTopic, in order, as publishAlerts does.
func (s *Store) publishAssessments(ctx context.Context, c *pgx.Conn, sink Sink, region string) (int, error) {
	var cursor int64
	err := c.QueryRow(ctx, `SELECT seq FROM outbox_cursor WHERE name = 'kafka-assessments'`).Scan(&cursor)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return 0, err
	}
	rows, err := c.Query(ctx, `SELECT seq, assessment_id, at, transition, actor, document FROM assessment_transitions
		WHERE seq > $1 AND at < now() - make_interval(secs => $2) ORDER BY seq LIMIT 500`, cursor, s.outboxDelay().Seconds())
	if err != nil {
		return 0, err
	}
	evs, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (CloudEvent, error) {
		var e CloudEvent
		var id uuid.UUID
		var what string
		err := r.Scan(&e.Sequence, &id, &e.Time, &what, &e.Actor, &e.Data)
		e.SpecVersion, e.Source, e.DataContentType, e.Region = "1.0", "kaldera/"+region+"/events", "application/json", region
		e.ID, e.Type, e.Subject, e.Time = fmt.Sprintf("%s-assessments-%d", region, e.Sequence), "id.kaldera.assessment."+what, id.String(), e.Time.UTC()
		return e, err
	})
	if err != nil || len(evs) == 0 {
		return 0, err
	}
	if err := sink.Publish(ctx, AssessmentTopic, evs); err != nil {
		return 0, err
	}
	_, err = c.Exec(ctx, `INSERT INTO outbox_cursor (name, seq) VALUES ('kafka-assessments', $1)
		ON CONFLICT (name) DO UPDATE SET seq = EXCLUDED.seq`, evs[len(evs)-1].Sequence)
	return len(evs), err
}
