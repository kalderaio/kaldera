package assistant

import (
	"context"
	"encoding/json"
	"errors"
	"hash/fnv"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// PG keeps everything in the service's own Postgres database (Schema's migrations).
type PG struct{ DB *pgxpool.Pool }

func (p *PG) Ping(ctx context.Context) error { return p.DB.Ping(ctx) }

func (p *PG) CreateConversation(ctx context.Context, c Conversation) error {
	_, err := p.DB.Exec(ctx, `INSERT INTO assistant_conversations (id, owner, title, app, created_at, updated_at)
		VALUES ($1, $2, $3, $4, $5, $6)`, c.ID, c.Owner, c.Title, c.App, c.CreatedAt, c.UpdatedAt)
	return err
}

const conversationCols = `id, owner, title, app, created_at, updated_at`

func scanConversation(r pgx.Row) (Conversation, error) {
	var c Conversation
	err := r.Scan(&c.ID, &c.Owner, &c.Title, &c.App, &c.CreatedAt, &c.UpdatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return c, ErrNotFound
	}
	return c, err
}

func (p *PG) ListConversations(ctx context.Context, owner, q string, before time.Time, limit int) ([]Conversation, error) {
	var b *time.Time
	if !before.IsZero() {
		b = &before
	}
	rows, err := p.DB.Query(ctx, `SELECT `+conversationCols+` FROM assistant_conversations c
		WHERE owner = $1 AND ($2::timestamptz IS NULL OR updated_at < $2)
		AND ($3 = '' OR title ILIKE '%' || $3 || '%' OR EXISTS (
			SELECT 1 FROM assistant_turns t WHERE t.conversation_id = c.id AND t.question ILIKE '%' || $3 || '%'))
		ORDER BY updated_at DESC, id DESC LIMIT $4`, owner, b, likeEscape(q), limit)
	if err != nil {
		return nil, err
	}
	out, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (Conversation, error) { return scanConversation(r) })
	if out == nil {
		out = []Conversation{}
	}
	return out, err
}

func likeEscape(s string) string {
	out := make([]rune, 0, len(s))
	for _, r := range s {
		if r == '%' || r == '_' || r == '\\' {
			out = append(out, '\\')
		}
		out = append(out, r)
	}
	return string(out)
}

func (p *PG) Conversation(ctx context.Context, id string) (Conversation, error) {
	return scanConversation(p.DB.QueryRow(ctx, `SELECT `+conversationCols+` FROM assistant_conversations WHERE id = $1`, id))
}

func (p *PG) RenameConversation(ctx context.Context, id, title string, at time.Time) error {
	tag, err := p.DB.Exec(ctx, `UPDATE assistant_conversations SET title = $2, updated_at = $3 WHERE id = $1`, id, title, at)
	if err == nil && tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return err
}

func (p *PG) DeleteConversation(ctx context.Context, id string) error {
	tag, err := p.DB.Exec(ctx, `DELETE FROM assistant_conversations WHERE id = $1`, id)
	if err == nil && tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return err
}

const turnCols = `id, conversation_id, owner, question, context, blocks, citations, status, stop, provider, model,
	COALESCE(feedback, ''), feedback_reason, feedback_note, created_at, finished_at`

func scanTurn(r pgx.Row) (TurnRow, error) {
	var t TurnRow
	var ctxJSON, blocks, cites []byte
	err := r.Scan(&t.ID, &t.Conversation, &t.Owner, &t.Question, &ctxJSON, &blocks, &cites, &t.Status, &t.Stop, &t.Provider,
		&t.Model, &t.Feedback, &t.FeedbackReason, &t.FeedbackNote, &t.CreatedAt, &t.FinishedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return t, ErrNotFound
	}
	t.Context, t.Blocks, t.Citations = ctxJSON, blocks, cites
	return t, err
}

func (p *PG) Turns(ctx context.Context, conversation string) ([]TurnRow, error) {
	rows, err := p.DB.Query(ctx, `SELECT `+turnCols+` FROM assistant_turns WHERE conversation_id = $1 ORDER BY created_at, id`, conversation)
	if err != nil {
		return nil, err
	}
	turns, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (TurnRow, error) { return scanTurn(r) })
	if err != nil {
		return nil, err
	}
	calls, err := p.DB.Query(ctx, `SELECT c.turn_id, c.call_id, c.tool, c.op, c.route, c.ok, c.status, c.ms FROM assistant_tool_calls c
		JOIN assistant_turns t ON t.id = c.turn_id WHERE t.conversation_id = $1 ORDER BY c.turn_id, c.seq`, conversation)
	if err != nil {
		return nil, err
	}
	byTurn := map[string][]toolRecord{}
	var turn string
	var rec toolRecord
	_, err = pgx.ForEachRow(calls, []any{&turn, &rec.Call, &rec.Tool, &rec.Op, &rec.Route, &rec.OK, &rec.Status, &rec.MS}, func() error {
		byTurn[turn] = append(byTurn[turn], rec)
		return nil
	})
	for i := range turns {
		turns[i].Tools = byTurn[turns[i].ID]
	}
	if turns == nil {
		turns = []TurnRow{}
	}
	return turns, err
}

func (p *PG) ToolResults(ctx context.Context, turn string) ([]toolRecord, error) {
	rows, err := p.DB.Query(ctx, `SELECT call_id, tool, op, route, ok, status, COALESCE(result, 'null'::jsonb) FROM assistant_tool_calls
		WHERE turn_id = $1 ORDER BY seq`, turn)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(r pgx.CollectableRow) (toolRecord, error) {
		var rec toolRecord
		var data []byte
		err := r.Scan(&rec.Call, &rec.Tool, &rec.Op, &rec.Route, &rec.OK, &rec.Status, &data)
		if string(data) != "null" {
			rec.Data = data
		}
		return rec, err
	})
}

func (p *PG) Turn(ctx context.Context, id string) (TurnRow, error) {
	return scanTurn(p.DB.QueryRow(ctx, `SELECT `+turnCols+` FROM assistant_turns WHERE id = $1`, id))
}

func (p *PG) StartTurn(ctx context.Context, t TurnRow, since time.Time) error {
	return pgx.BeginFunc(ctx, p.DB, func(tx pgx.Tx) error {
		// One running turn per person, among the replicas.
		if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtextextended('assistant.turn.' || $1, 0))`, t.Owner); err != nil {
			return err
		}
		var busy bool
		if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM assistant_turns WHERE owner = $1 AND status = 'running' AND created_at > $2)`,
			t.Owner, since).Scan(&busy); err != nil {
			return err
		}
		if busy {
			return ErrBusy
		}
		tag, err := tx.Exec(ctx, `UPDATE assistant_conversations SET updated_at = $2 WHERE id = $1`, t.Conversation, t.CreatedAt)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			return ErrNotFound
		}
		_, err = tx.Exec(ctx, `INSERT INTO assistant_turns (id, conversation_id, owner, question, context, status, provider, model, created_at)
			VALUES ($1, $2, $3, $4, $5, 'running', $6, $7, $8)`, t.ID, t.Conversation, t.Owner, t.Question, nullJSON(t.Context), t.Provider, t.Model, t.CreatedAt)
		return err
	})
}

func nullJSON(b json.RawMessage) any {
	if len(b) == 0 {
		return nil
	}
	return []byte(b)
}

func (p *PG) FinishTurn(ctx context.Context, t TurnRow, u UsageRow) error {
	return pgx.BeginFunc(ctx, p.DB, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `INSERT INTO assistant_usage (day, person, provider, model, turn_id, turns, tool_calls,
			input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost) VALUES ($1, $2, $3, $4, $5, 1, $6, $7, $8, $9, $10, $11)`,
			u.Day, u.Person, u.Provider, u.Model, u.Turn, u.ToolCalls, u.Input, u.Output, u.CacheRead, u.CacheWrite, u.Cost); err != nil {
			return err
		}
		tag, err := tx.Exec(ctx, `UPDATE assistant_turns SET blocks = $2, citations = $3, status = $4, stop = $5, model = $6, finished_at = $7
			WHERE id = $1`, t.ID, []byte(t.Blocks), []byte(t.Citations), t.Status, t.Stop, t.Model, t.FinishedAt)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			// The conversation was deleted while the turn ran; the usage row stays.
			return nil
		}
		for i, c := range t.Tools {
			if _, err := tx.Exec(ctx, `INSERT INTO assistant_tool_calls (turn_id, call_id, seq, tool, op, route, params, ok, status, ms, digest, result, created_at)
				VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) ON CONFLICT DO NOTHING`,
				t.ID, c.Call, i, c.Tool, c.Op, c.Route, jsonOrEmpty(c.Input), c.OK, c.Status, c.MS, c.Digest, validJSON(c.Data), c.At); err != nil {
				return err
			}
		}
		_, err = tx.Exec(ctx, `UPDATE assistant_conversations SET updated_at = GREATEST(updated_at, $2) WHERE id = $1`, t.Conversation, t.FinishedAt)
		return err
	})
}

func jsonOrEmpty(b json.RawMessage) []byte {
	if !json.Valid(b) {
		return []byte("{}")
	}
	return b
}

func validJSON(b json.RawMessage) any {
	if len(b) == 0 || !json.Valid(b) {
		return nil
	}
	return []byte(b)
}

func (p *PG) RequestCancel(ctx context.Context, turn string) error {
	_, err := p.DB.Exec(ctx, `UPDATE assistant_turns SET cancel_requested = true WHERE id = $1 AND status = 'running'`, turn)
	return err
}

func (p *PG) CancelRequested(ctx context.Context, turn string) (bool, error) {
	var v bool
	err := p.DB.QueryRow(ctx, `SELECT cancel_requested FROM assistant_turns WHERE id = $1`, turn).Scan(&v)
	if errors.Is(err, pgx.ErrNoRows) {
		return true, nil
	}
	return v, err
}

func (p *PG) RunningTurn(ctx context.Context, owner string, since time.Time) (string, error) {
	var id string
	err := p.DB.QueryRow(ctx, `SELECT id FROM assistant_turns WHERE owner = $1 AND status = 'running' AND created_at > $2
		ORDER BY created_at DESC LIMIT 1`, owner, since).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", nil
	}
	return id, err
}

func (p *PG) RateTurn(ctx context.Context, turn, rating, reason, note string) error {
	tag, err := p.DB.Exec(ctx, `UPDATE assistant_turns SET feedback = $2, feedback_reason = $3, feedback_note = $4 WHERE id = $1`, turn, rating, reason, note)
	if err == nil && tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return err
}

func (p *PG) Draft(ctx context.Context, id string) (DraftRow, error) {
	var d DraftRow
	var fields []byte
	err := p.DB.QueryRow(ctx, `SELECT id, conversation_id, turn_id, owner, kind, op, title, target, fields, saved_as, saved_at, created_at
		FROM assistant_drafts WHERE id = $1`, id).Scan(&d.ID, &d.Conversation, &d.Turn, &d.Owner, &d.Kind, &d.Op, &d.Title, &d.Target, &fields,
		&d.SavedAs, &d.SavedAt, &d.CreatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return d, ErrNotFound
	}
	d.Fields = fields
	return d, err
}

func (p *PG) PutDraft(ctx context.Context, d DraftRow) error {
	_, err := p.DB.Exec(ctx, `INSERT INTO assistant_drafts (id, conversation_id, turn_id, owner, kind, op, title, target, fields, created_at)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`, d.ID, d.Conversation, d.Turn, d.Owner, d.Kind, d.Op, d.Title, d.Target, []byte(d.Fields), d.CreatedAt)
	return err
}

func (p *PG) ClaimDraft(ctx context.Context, id string, now, until time.Time) (bool, error) {
	tag, err := p.DB.Exec(ctx, `UPDATE assistant_drafts SET saving_until = $3
		WHERE id = $1 AND saved_as = '' AND (saving_until IS NULL OR saving_until <= $2)`, id, now, until)
	if err != nil {
		return false, err
	}
	return tag.RowsAffected() == 1, nil
}

func (p *PG) SavedDraft(ctx context.Context, id, savedAs string, at time.Time) error {
	if savedAs == "" {
		_, err := p.DB.Exec(ctx, `UPDATE assistant_drafts SET saving_until = NULL WHERE id = $1`, id)
		return err
	}
	_, err := p.DB.Exec(ctx, `UPDATE assistant_drafts SET saved_as = $2, saved_at = $3, saving_until = NULL WHERE id = $1`, id, savedAs, at)
	return err
}

func (p *PG) AddUsage(ctx context.Context, u UsageRow) error {
	_, err := p.DB.Exec(ctx, `INSERT INTO assistant_usage (day, person, provider, model, turn_id, turns, tool_calls,
		input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
		u.Day, u.Person, u.Provider, u.Model, u.Turn, u.Turns, u.ToolCalls, u.Input, u.Output, u.CacheRead, u.CacheWrite, u.Cost)
	return err
}

func (p *PG) Spent(ctx context.Context, person string, d time.Time) (Usage, float64, error) {
	var u Usage
	var cost float64
	err := p.DB.QueryRow(ctx, `SELECT COALESCE(SUM(input_tokens), 0), COALESCE(SUM(output_tokens), 0), COALESCE(SUM(cache_read_tokens), 0),
		COALESCE(SUM(cache_write_tokens), 0), COALESCE(SUM(cost), 0) FROM assistant_usage WHERE day = $1 AND ($2 = '' OR person = $2)`,
		day(d), person).Scan(&u.Input, &u.Output, &u.CacheRead, &u.CacheWrite, &cost)
	return u, cost, err
}

func (p *PG) Usage(ctx context.Context, from, to time.Time, by string) ([]UsageRow, error) {
	rows, err := p.DB.Query(ctx, `SELECT day, person, provider, model, SUM(turns), SUM(tool_calls), SUM(input_tokens), SUM(output_tokens),
		SUM(cache_read_tokens), SUM(cache_write_tokens), SUM(cost) FROM assistant_usage WHERE day BETWEEN $1 AND $2
		GROUP BY day, person, provider, model`, day(from), day(to))
	if err != nil {
		return nil, err
	}
	all, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (UsageRow, error) {
		var u UsageRow
		err := r.Scan(&u.Day, &u.Person, &u.Provider, &u.Model, &u.Turns, &u.ToolCalls, &u.Input, &u.Output, &u.CacheRead, &u.CacheWrite, &u.Cost)
		u.Day = day(u.Day)
		return u, err
	})
	if err != nil {
		return nil, err
	}
	return sumUsage(all, by), nil
}

func (p *PG) Sweep(ctx context.Context, now time.Time, r Retention, staleBefore time.Time) (Swept, error) {
	var s Swept
	tag, err := p.DB.Exec(ctx, `UPDATE assistant_turns SET status = 'failed', stop = $2, finished_at = $3
		WHERE status = 'running' AND created_at < $1`, staleBefore, stopError, now)
	if err != nil {
		return s, err
	}
	s.Stale = tag.RowsAffected()
	if r.ConversationsDays > 0 {
		cut := now.AddDate(0, 0, -r.ConversationsDays)
		for {
			tag, err := p.DB.Exec(ctx, `DELETE FROM assistant_conversations WHERE id IN (
				SELECT id FROM assistant_conversations WHERE updated_at < $1 LIMIT 500)`, cut)
			if err != nil {
				return s, err
			}
			s.Conversations += tag.RowsAffected()
			if tag.RowsAffected() < 500 {
				break
			}
		}
	}
	if r.UsageDays > 0 {
		tag, err := p.DB.Exec(ctx, `DELETE FROM assistant_usage WHERE day < $1`, day(now).AddDate(0, 0, -r.UsageDays))
		if err != nil {
			return s, err
		}
		s.Usage = tag.RowsAffected()
	}
	return s, nil
}

// Exclusive holds a session advisory lock on one connection while fn runs.
func (p *PG) Exclusive(ctx context.Context, name string, fn func(context.Context) error) (bool, error) {
	h := fnv.New64a()
	_, _ = h.Write([]byte("kaldera.assistant." + name))
	key := int64(h.Sum64())
	conn, err := p.DB.Acquire(ctx)
	if err != nil {
		return false, err
	}
	defer conn.Release()
	var got bool
	if err := conn.QueryRow(ctx, `SELECT pg_try_advisory_lock($1)`, key).Scan(&got); err != nil || !got {
		return false, err
	}
	defer conn.Exec(context.WithoutCancel(ctx), `SELECT pg_advisory_unlock($1)`, key) //nolint:errcheck // released with the session otherwise
	return true, fn(ctx)
}
