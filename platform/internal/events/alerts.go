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

// Activity alerts: rules over the catalogue, evaluated by one replica, stored with every transition.

const lockKeyAlerts = 0x63646e07 // "cdn" 07: the one evaluator among the replicas

// AlertTopic carries alert transitions.
const AlertTopic = "alert.activity.v1"

// Alert is one firing (or past) alert of a rule.
type Alert struct {
	Name           string     `json:"name"`
	ID             string     `json:"id"`
	Volcano        string     `json:"volcano"`
	RuleID         string     `json:"rule_id"`
	DisplayName    string     `json:"display_name"`
	Severity       string     `json:"severity"`
	Measure        string     `json:"measure"`
	Types          []string   `json:"types"`
	WindowS        int        `json:"window_s"`
	Threshold      float64    `json:"threshold"`
	State          string     `json:"state"`
	StartedAt      time.Time  `json:"started_at"`
	UpdatedAt      time.Time  `json:"updated_at"`
	ResolvedAt     *time.Time `json:"resolved_at"`
	Value          float64    `json:"value"`
	Peak           float64    `json:"peak"`
	EventIDs       []string   `json:"event_ids"`
	AcknowledgedBy string     `json:"acknowledged_by"`
	AcknowledgedAt *time.Time `json:"acknowledged_at"`
}

// RuleStatus is a rule with its current value, for gauges.
type RuleStatus struct {
	Rule
	Value   float64 `json:"value"`
	Ratio   float64 `json:"ratio"` // value / threshold
	State   string  `json:"state"` // firing or ok
	AlertID string  `json:"alert_id,omitempty"`
}

// Transition is one change of an alert, as delivered to streams, Kafka and webhooks.
type Transition struct {
	Seq        int64     `json:"seq"`
	Transition string    `json:"transition"`
	At         time.Time `json:"at"`
	Actor      string    `json:"actor"`
	Alert      Alert     `json:"alert"`
}

const alertCols = `id, volcano, rule_id, name, severity, measure, types, window_s, threshold, state, started_at, updated_at,
	resolved_at, value, peak, event_ids, acknowledged_by, acknowledged_at`

func scanAlert(r pgx.Row) (Alert, error) {
	var a Alert
	var id uuid.UUID
	var evs []uuid.UUID
	err := r.Scan(&id, &a.Volcano, &a.RuleID, &a.DisplayName, &a.Severity, &a.Measure, &a.Types, &a.WindowS, &a.Threshold, &a.State,
		&a.StartedAt, &a.UpdatedAt, &a.ResolvedAt, &a.Value, &a.Peak, &evs, &a.AcknowledgedBy, &a.AcknowledgedAt)
	if err != nil {
		return a, err
	}
	a.ID = id.String()
	a.Name = alertName(a.ID)
	a.EventIDs = make([]string, len(evs))
	for i, e := range evs {
		a.EventIDs[i] = e.String()
	}
	return a, err
}

// ruleValue is a rule's measure now, and its newest events (at most 20).
func ruleValue(ctx context.Context, q querier, volcano string, r Rule, now time.Time) (float64, []uuid.UUID, error) {
	var count int
	var energy float64
	var mag *float64
	var ids []uuid.UUID
	err := q.QueryRow(ctx, `SELECT count(*), coalesce(sum(energy_j), 0), max(magnitude),
			coalesce((array_agg(id ORDER BY time DESC))[1:20], '{}')
		FROM events WHERE catalogue = 'main' AND volcano = $1 AND type = ANY($2) AND time > $3 AND time <= $4
		AND deleted_at IS NULL AND evaluation_status <> 'rejected'`,
		volcano, r.Types, now.Add(-time.Duration(r.WindowS)*time.Second), now).Scan(&count, &energy, &mag, &ids)
	if err != nil {
		return 0, nil, err
	}
	switch r.Measure {
	case "energy_j":
		return energy, ids, nil
	case "magnitude_max":
		if mag == nil {
			return 0, ids, nil
		}
		return *mag, ids, nil
	}
	return float64(count), ids, nil
}

func openAlert(ctx context.Context, q querier, volcano, rule string, lock bool) (Alert, bool, error) {
	sql := `SELECT ` + alertCols + ` FROM alerts WHERE volcano = $1 AND rule_id = $2 AND state = 'firing'`
	if lock {
		sql += ` FOR UPDATE`
	}
	a, err := scanAlert(q.QueryRow(ctx, sql, volcano, rule))
	if errors.Is(err, pgx.ErrNoRows) {
		return a, false, nil
	}
	return a, err == nil, err
}

func getAlert(ctx context.Context, q querier, id string) (Alert, error) {
	if _, err := uuid.Parse(id); err != nil {
		return Alert{}, ErrNotFound
	}
	a, err := scanAlert(q.QueryRow(ctx, `SELECT `+alertCols+` FROM alerts WHERE id = $1`, id))
	if errors.Is(err, pgx.ErrNoRows) {
		return a, ErrNotFound
	}
	return a, err
}

// transition records a change of an alert (read back after the change) and notifies every replica after commit.
func transition(ctx context.Context, tx pgx.Tx, id, what, actor string) (Transition, error) {
	a, err := getAlert(ctx, tx, id)
	if err != nil {
		return Transition{}, err
	}
	doc, _ := json.Marshal(a)
	t := Transition{Transition: what, Actor: actor, Alert: a}
	if err := tx.QueryRow(ctx, `INSERT INTO alert_transitions (alert_id, transition, actor, document) VALUES ($1, $2, $3, $4)
		RETURNING seq, at`, id, what, actor, doc).Scan(&t.Seq, &t.At); err != nil {
		return t, err
	}
	_, err = tx.Exec(ctx, `SELECT pg_notify($1, $2)`, notifyChannel, "alert:"+id+" "+what)
	return t, err
}

// EvaluateRule brings one rule's alert up to date at now and returns the transition it made, if any.
func (s *Store) EvaluateRule(ctx context.Context, volcano string, r Rule, now time.Time) (*Transition, error) {
	var out *Transition
	err := s.inTx(ctx, func(tx pgx.Tx) error {
		value, ids, err := ruleValue(ctx, tx, volcano, r, now)
		if err != nil {
			return err
		}
		a, open, err := openAlert(ctx, tx, volcano, r.ID, true)
		if err != nil {
			return err
		}
		record := func(id, what string) error {
			t, err := transition(ctx, tx, id, what, "rules")
			out = &t
			return err
		}
		switch {
		case !open && value >= r.Threshold:
			id := uuid.New().String()
			if _, err := tx.Exec(ctx, `INSERT INTO alerts (id, volcano, rule_id, name, severity, measure, types, window_s,
				threshold, state, started_at, updated_at, value, peak, event_ids)
				VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'firing', $10, $10, $11, $11, $12)`,
				id, volcano, r.ID, r.DisplayName, r.Severity, r.Measure, r.Types, r.WindowS, r.Threshold, now, value, ids); err != nil {
				return err
			}
			return record(id, "firing")
		case !open:
			return nil
		case value >= r.Threshold:
			grew := value > a.Peak
			if _, err := tx.Exec(ctx, `UPDATE alerts SET value = $2, peak = greatest(peak, $2), below_since = NULL,
				event_ids = CASE WHEN $2 > peak THEN $3 ELSE event_ids END, updated_at = CASE WHEN $2 > peak THEN $4 ELSE updated_at END
				WHERE id = $1`, a.ID, value, ids, now); err != nil {
				return err
			}
			if grew {
				return record(a.ID, "updated")
			}
			return nil
		default:
			var below *time.Time
			if err := tx.QueryRow(ctx, `UPDATE alerts SET value = $2, below_since = coalesce(below_since, $3) WHERE id = $1
				RETURNING below_since`, a.ID, value, now).Scan(&below); err != nil {
				return err
			}
			if below != nil && now.Sub(*below) >= time.Duration(r.ClearS)*time.Second {
				if _, err := tx.Exec(ctx, `UPDATE alerts SET state = 'resolved', resolved_at = $2, updated_at = $2 WHERE id = $1`,
					a.ID, now); err != nil {
					return err
				}
				return record(a.ID, "resolved")
			}
			return nil
		}
	})
	return out, err
}

// Acknowledge records who took note of an alert; acknowledging twice keeps the first.
func (s *Store) Acknowledge(ctx context.Context, id, actor string) (Alert, error) {
	var out Alert
	if _, err := uuid.Parse(id); err != nil {
		return out, ErrNotFound
	}
	err := s.inTx(ctx, func(tx pgx.Tx) error {
		tag, err := tx.Exec(ctx, `UPDATE alerts SET acknowledged_by = $2, acknowledged_at = now() WHERE id = $1 AND acknowledged_at IS NULL`, id, actor)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			out, err = getAlert(ctx, tx, id)
			return err
		}
		t, err := transition(ctx, tx, id, "acknowledged", actor)
		out = t.Alert
		return err
	})
	return out, err
}

// Alerts lists a volcano's alerts, newest first; state is firing, resolved, or empty for all.
func (s *Store) Alerts(ctx context.Context, volcano, state string, limit int) ([]Alert, error) {
	sql := `SELECT ` + alertCols + ` FROM alerts WHERE volcano = $1`
	args := []any{volcano}
	if state != "" {
		sql += ` AND state = $2`
		args = append(args, state)
	}
	args = append(args, limit)
	rows, err := s.db.Query(ctx, sql+fmt.Sprintf(` ORDER BY started_at DESC LIMIT $%d`, len(args)), args...)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(r pgx.CollectableRow) (Alert, error) { return scanAlert(r) })
}

// RuleStatuses returns each rule of a volcano with its value now.
func (s *Store) RuleStatuses(ctx context.Context, v Volcano, now time.Time) ([]RuleStatus, error) {
	out := []RuleStatus{}
	for _, r := range v.Alerts.Rules {
		value, _, err := ruleValue(ctx, s.db, v.ID, r, now)
		if err != nil {
			return nil, err
		}
		a, open, err := openAlert(ctx, s.db, v.ID, r.ID, false)
		if err != nil {
			return nil, err
		}
		st := RuleStatus{Rule: r, Value: value, Ratio: value / r.Threshold, State: "ok"}
		if open {
			st.State, st.AlertID = "firing", a.ID
		}
		out = append(out, st)
	}
	return out, nil
}

// RunAlerts evaluates every rule after each catalogue change (changed) and every 15 s, on one replica at a time,
// and routes the transitions to their channels.
func (s *Store) RunAlerts(ctx context.Context, cfg func() Config, changed <-chan struct{}, hook func(Volcano, Transition)) {
	for ctx.Err() == nil {
		if err := s.leadAlerts(ctx, cfg, changed, hook); err != nil && ctx.Err() == nil {
			slog.Warn("events: alert evaluation stopped; retrying", "err", err)
		}
		select {
		case <-ctx.Done():
		case <-time.After(5 * time.Second):
		}
	}
}

func (s *Store) leadAlerts(ctx context.Context, current func() Config, changed <-chan struct{}, hook func(Volcano, Transition)) error {
	c, err := s.db.Acquire(ctx)
	if err != nil {
		return err
	}
	defer c.Release()
	var got bool
	if err := c.QueryRow(ctx, `SELECT pg_try_advisory_lock($1)`, lockKeyAlerts).Scan(&got); err != nil || !got {
		return err
	}
	defer c.Exec(context.Background(), `SELECT pg_advisory_unlock($1)`, lockKeyAlerts) //nolint:errcheck // the session ends anyway
	tick := time.NewTicker(15 * time.Second)
	defer tick.Stop()
	router := &Router{Store: s}
	for {
		cfg := current()
		router.Config = cfg
		if err := router.Dispatch(ctx); err != nil {
			slog.Warn("events: alert routing", "err", err) // retried on the next pass; evaluation goes on
		}
		for _, v := range cfg.Volcanoes {
			for _, r := range v.Alerts.Rules {
				t, err := s.EvaluateRule(ctx, v.ID, r, time.Now().UTC())
				if err != nil {
					return err
				}
				if t != nil && hook != nil {
					hook(v, *t)
				}
			}
		}
		select {
		case <-ctx.Done():
			return nil
		case <-changed:
		case <-tick.C:
		}
	}
}
