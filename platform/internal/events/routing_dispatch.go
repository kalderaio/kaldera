package events

// Alert dispatch: transitions and escalations become deliveries, sent with retries.

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"math"
	"sort"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// Delivery is one row of GET /v1/alerts/{id}/deliveries.
type Delivery struct {
	ID         int64      `json:"id"`
	AlertID    string     `json:"alert_id"`
	Transition string     `json:"transition"`
	Route      string     `json:"route"`
	Channel    string     `json:"channel"`
	Kind       string     `json:"kind"`
	Escalation bool       `json:"escalation"`
	Status     string     `json:"status"`
	Attempts   int        `json:"attempts"`
	LastError  string     `json:"last_error,omitempty"`
	CreatedAt  time.Time  `json:"created_at"`
	SentAt     *time.Time `json:"sent_at"`
}

// Retry policy: backoff doubling from 30 s up to 5 min; after 30 min a delivery is failed.
const (
	retryFirst = 30 * time.Second
	retryMax   = 5 * time.Minute
	giveUp     = 30 * time.Minute
)

// Router turns transitions into deliveries and sends them.
type Router struct {
	Store  *Store
	Config Config
	Now    func() time.Time
}

func (r *Router) now() time.Time {
	if r.Now != nil {
		return r.Now()
	}
	return time.Now().UTC()
}

// Dispatch runs one pass: queue new transitions, queue due escalations, send what is due.
func (r *Router) Dispatch(ctx context.Context) error {
	if len(r.Config.Routing.Routes) == 0 {
		return nil
	}
	if err := r.enqueue(ctx); err != nil {
		return err
	}
	if err := r.escalate(ctx); err != nil {
		return err
	}
	return r.deliver(ctx)
}

func (r *Router) enqueue(ctx context.Context) error {
	return r.Store.inTx(ctx, func(tx pgx.Tx) error {
		var cursor int64
		err := tx.QueryRow(ctx, `SELECT seq FROM outbox_cursor WHERE name = 'routing' FOR UPDATE`).Scan(&cursor)
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return err
		}
		// As for the outbox: a transition younger than a few seconds may still have an earlier one committing.
		rows, err := tx.Query(ctx, `SELECT seq, transition, document FROM alert_transitions
			WHERE seq > $1 AND at < now() - make_interval(secs => $2) ORDER BY seq LIMIT 500`, cursor, OutboxDelay.Seconds())
		if err != nil {
			return err
		}
		type tr struct {
			seq  int64
			what string
			a    Alert
		}
		var trs []tr
		for rows.Next() {
			var t tr
			var doc []byte
			if err := rows.Scan(&t.seq, &t.what, &doc); err != nil {
				rows.Close()
				return err
			}
			if err := json.Unmarshal(doc, &t.a); err != nil {
				rows.Close()
				return err
			}
			trs = append(trs, t)
		}
		rows.Close()
		if err := rows.Err(); err != nil || len(trs) == 0 {
			return err
		}
		for _, t := range trs {
			for _, rt := range r.Config.Routing.Routes {
				if rt.EscalateAfterS > 0 || !rt.matches(t.a) || !contains(rt.Transitions, t.what) {
					continue
				}
				for _, ch := range rt.Channels {
					if _, err := tx.Exec(ctx, `INSERT INTO alert_deliveries (alert_id, transition_seq, transition, route, channel, kind,
						next_attempt_at, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $7) ON CONFLICT DO NOTHING`, t.a.ID, t.seq, t.what, rt.Name, ch,
						r.Config.Routing.Channels[ch].Kind, r.now()); err != nil {
						return err
					}
				}
			}
		}
		_, err = tx.Exec(ctx, `INSERT INTO outbox_cursor (name, seq) VALUES ('routing', $1)
			ON CONFLICT (name) DO UPDATE SET seq = EXCLUDED.seq`, trs[len(trs)-1].seq)
		return err
	})
}

func (r *Router) escalate(ctx context.Context) error {
	now := r.now()
	for _, rt := range r.Config.Routing.Routes {
		if rt.EscalateAfterS == 0 {
			continue
		}
		rows, err := r.Store.db.Query(ctx, `SELECT `+alertCols+` FROM alerts WHERE state = 'firing' AND acknowledged_at IS NULL
			AND started_at <= $1`, now.Add(-time.Duration(rt.EscalateAfterS)*time.Second))
		if err != nil {
			return err
		}
		as, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (Alert, error) { return scanAlert(r) })
		if err != nil {
			return err
		}
		for _, a := range as {
			if !rt.matches(a) {
				continue
			}
			for _, ch := range rt.Channels {
				if _, err := r.Store.db.Exec(ctx, `INSERT INTO alert_deliveries (alert_id, transition, route, channel, kind,
					next_attempt_at, created_at) VALUES ($1, 'escalation', $2, $3, $4, $5, $5) ON CONFLICT DO NOTHING`, a.ID, rt.Name, ch,
					r.Config.Routing.Channels[ch].Kind, r.now()); err != nil {
					return err
				}
			}
		}
	}
	return nil
}

func (r *Router) deliver(ctx context.Context) error {
	rows, err := r.Store.db.Query(ctx, `SELECT d.id, d.alert_id, d.transition, d.route, d.channel, d.created_at,
			coalesce((SELECT t.actor FROM alert_transitions t WHERE t.seq = d.transition_seq), '')
		FROM alert_deliveries d WHERE d.status = 'pending' AND d.next_attempt_at <= $1 ORDER BY d.id LIMIT 50`, r.now())
	if err != nil {
		return err
	}
	type due struct {
		id                          int64
		alertID                     uuid.UUID
		what, route, channel, actor string
		created                     time.Time
	}
	var ds []due
	for rows.Next() {
		var d due
		if err := rows.Scan(&d.id, &d.alertID, &d.what, &d.route, &d.channel, &d.created, &d.actor); err != nil {
			rows.Close()
			return err
		}
		ds = append(ds, d)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}
	vs := r.Config.byID()
	for _, d := range ds {
		a, err := getAlert(ctx, r.Store.db, d.alertID.String())
		if err != nil {
			return err
		}
		ch, ok := r.Config.Routing.Channels[d.channel]
		var sendErr error
		if !ok {
			sendErr = fmt.Errorf("channel %s is no longer configured", d.channel)
		} else {
			esc := 0
			for _, rt := range r.Config.Routing.Routes {
				if rt.Name == d.route {
					esc = rt.EscalateAfterS
				}
			}
			v := vs[a.Volcano]
			name := v.DisplayName
			if name == "" {
				name = a.Volcano
			}
			subj, text := Message(r.Config.Routing.Language, a, d.what, d.actor, esc, v.loc, r.Config.Routing.ConsoleURL, name)
			cctx, cancel := context.WithTimeout(ctx, 30*time.Second)
			sendErr = ch.Send(cctx, Notification{Subject: subj, Text: text, Transition: d.what, Alert: &a, At: r.now()})
			cancel()
		}
		if sendErr == nil {
			_, err = r.Store.db.Exec(ctx, `UPDATE alert_deliveries SET status = 'sent', attempts = attempts + 1, sent_at = $2,
				last_error = '' WHERE id = $1`, d.id, r.now())
		} else {
			var attempts int
			if err := r.Store.db.QueryRow(ctx, `SELECT attempts FROM alert_deliveries WHERE id = $1`, d.id).Scan(&attempts); err != nil {
				return err
			}
			wait := time.Duration(math.Min(float64(retryMax), float64(retryFirst)*math.Pow(2, float64(attempts))))
			status := "pending"
			if r.now().Add(wait).Sub(d.created) > giveUp {
				status = "failed"
			}
			slog.Warn("events: alert delivery failed", "alert", a.ID, "channel", d.channel, "attempt", attempts+1, "err", sendErr)
			_, err = r.Store.db.Exec(ctx, `UPDATE alert_deliveries SET status = $2, attempts = attempts + 1, last_error = $3,
				next_attempt_at = $4 WHERE id = $1`, d.id, status, truncate(sendErr.Error(), 500), r.now().Add(wait))
		}
		if err != nil {
			return err
		}
	}
	return nil
}

func truncate(s string, n int) string {
	if len(s) <= n {
		return s
	}
	return s[:n]
}

// Deliveries lists an alert's notifications, oldest first.
func (s *Store) Deliveries(ctx context.Context, alertID string) ([]Delivery, error) {
	if _, err := uuid.Parse(alertID); err != nil {
		return nil, ErrNotFound
	}
	rows, err := s.db.Query(ctx, `SELECT id, alert_id, transition, route, channel, kind, transition_seq IS NULL, status,
		attempts, last_error, created_at, sent_at FROM alert_deliveries WHERE alert_id = $1 ORDER BY id`, alertID)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(r pgx.CollectableRow) (Delivery, error) {
		var d Delivery
		var id uuid.UUID
		err := r.Scan(&d.ID, &id, &d.Transition, &d.Route, &d.Channel, &d.Kind, &d.Escalation, &d.Status, &d.Attempts,
			&d.LastError, &d.CreatedAt, &d.SentAt)
		d.AlertID = id.String()
		return d, err
	})
}

// ChannelView is a channel as the console shows it: its kind and a target with secrets left out.
type ChannelView struct {
	Name   string `json:"name"`
	Kind   string `json:"kind"`
	Target string `json:"target"`
}

func (c Channel) target() string {
	switch c.Kind {
	case "telegram":
		return "chat " + c.ChatID
	case "email":
		return strings.Join(c.To, ", ")
	}
	return "(URL in secret " + c.Secret + ")"
}

// RoutingView is GET /v1/alert-routing.
func (r Routing) View() map[string]any {
	chs := []ChannelView{}
	for name, c := range r.Channels {
		chs = append(chs, ChannelView{Name: name, Kind: c.Kind, Target: c.target()})
	}
	sort.Slice(chs, func(i, j int) bool { return chs[i].Name < chs[j].Name })
	routes := r.Routes
	if routes == nil {
		routes = []Route{}
	}
	return map[string]any{"language": r.Language, "channels": chs, "routes": routes}
}
