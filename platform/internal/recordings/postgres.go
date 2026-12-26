package recordings

import (
	"context"
	"encoding/json"
	"errors"
	"hash/fnv"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/openkaldera/kaldera/contracts/go/wire"
)

// PG keeps recordings in the live service's database (its migrations create the tables).
type PG struct{ DB *pgxpool.Pool }

func (p PG) Overrides(ctx context.Context) ([]Override, error) {
	rows, err := p.DB.Query(ctx, `SELECT sid, cold_after_days, delete_after_days, updated_by, updated_at FROM live_retention_overrides ORDER BY sid`)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(r pgx.CollectableRow) (Override, error) {
		var o Override
		err := r.Scan(&o.SID, &o.ColdAfterDays, &o.DeleteAfterDays, &o.UpdatedBy, &o.UpdatedAt)
		o.UpdatedAt = o.UpdatedAt.UTC()
		return o, err
	})
}

func (p PG) PutOverride(ctx context.Context, o Override) error {
	_, err := p.DB.Exec(ctx, `INSERT INTO live_retention_overrides (sid, cold_after_days, delete_after_days, updated_by, updated_at)
VALUES ($1, $2, $3, $4, $5) ON CONFLICT (sid) DO UPDATE SET cold_after_days = EXCLUDED.cold_after_days,
  delete_after_days = EXCLUDED.delete_after_days, updated_by = EXCLUDED.updated_by, updated_at = EXCLUDED.updated_at`,
		o.SID, o.ColdAfterDays, o.DeleteAfterDays, o.UpdatedBy, o.UpdatedAt)
	return err
}

func (p PG) DeleteOverride(ctx context.Context, sid string) (bool, error) {
	tag, err := p.DB.Exec(ctx, `DELETE FROM live_retention_overrides WHERE sid = $1`, sid)
	return tag.RowsAffected() > 0, err
}

func (p PG) Rules(ctx context.Context) (RuleSet, error) {
	var raw []byte
	rs := RuleSet{Rules: []Rule{}}
	err := p.DB.QueryRow(ctx, `SELECT doc, updated_by, updated_at FROM live_clip_rules WHERE id = 1`).Scan(&raw, &rs.UpdatedBy, &rs.UpdatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return rs, nil
	}
	if err != nil {
		return rs, err
	}
	rs.UpdatedAt = rs.UpdatedAt.UTC()
	return rs, json.Unmarshal(raw, &rs.Rules)
}

func (p PG) PutRules(ctx context.Context, rs RuleSet) error {
	raw, err := json.Marshal(rs.Rules)
	if err != nil {
		return err
	}
	_, err = p.DB.Exec(ctx, `INSERT INTO live_clip_rules (id, doc, updated_at, updated_by) VALUES (1, $1, $2, $3)
ON CONFLICT (id) DO UPDATE SET doc = EXCLUDED.doc, updated_at = EXCLUDED.updated_at, updated_by = EXCLUDED.updated_by`,
		raw, rs.UpdatedAt, rs.UpdatedBy)
	return err
}

const clipCols = `id, sid, station_id, from_at, to_at, reason, ref, title, keep, requested_by, requested_at, state, state_reason, files, sent, bytes, detail, updated_at`

func scanClip(r pgx.CollectableRow) (Clip, error) {
	var c Clip
	err := r.Scan(&c.ID, &c.SID, &c.StationID, &c.From, &c.To, &c.Reason, &c.Ref, &c.Title, &c.Keep, &c.RequestedBy, &c.RequestedAt,
		&c.State, &c.StateReason, &c.Files, &c.Sent, &c.Bytes, &c.Detail, &c.UpdatedAt)
	c.From, c.To, c.RequestedAt, c.UpdatedAt = c.From.UTC(), c.To.UTC(), c.RequestedAt.UTC(), c.UpdatedAt.UTC()
	return c, err
}

func (p PG) AddClip(ctx context.Context, c Clip) (Clip, bool, error) {
	tag, err := p.DB.Exec(ctx, `INSERT INTO live_clips (`+clipCols+`) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)
ON CONFLICT DO NOTHING`, c.ID, c.SID, c.StationID, c.From, c.To, c.Reason, c.Ref, c.Title, c.Keep, c.RequestedBy, c.RequestedAt,
		c.State, c.StateReason, c.Files, c.Sent, c.Bytes, c.Detail, c.UpdatedAt)
	if err != nil {
		return Clip{}, false, err
	}
	if tag.RowsAffected() == 1 {
		return c, true, nil
	}
	rows, err := p.DB.Query(ctx, `SELECT `+clipCols+` FROM live_clips WHERE (sid = $1 AND reason = $2 AND ref = $3 AND ref <> '') OR id = $4 LIMIT 1`,
		c.SID, c.Reason, c.Ref, c.ID)
	if err != nil {
		return Clip{}, false, err
	}
	old, err := pgx.CollectExactlyOneRow(rows, scanClip)
	return old, false, err
}

func (p PG) Clip(ctx context.Context, id string) (Clip, error) {
	rows, err := p.DB.Query(ctx, `SELECT `+clipCols+` FROM live_clips WHERE id = $1`, id)
	if err != nil {
		return Clip{}, err
	}
	c, err := pgx.CollectExactlyOneRow(rows, scanClip)
	if errors.Is(err, pgx.ErrNoRows) {
		return Clip{}, ErrNotFound
	}
	return c, err
}

func (p PG) Clips(ctx context.Context, q ClipQuery) ([]Clip, error) {
	limit := q.Limit
	if limit <= 0 {
		limit = 100000
	}
	rows, err := p.DB.Query(ctx, `SELECT `+clipCols+` FROM live_clips
WHERE (cardinality($1::text[]) = 0 OR sid = ANY($1)) AND (cardinality($2::text[]) = 0 OR state = ANY($2))
AND ($4::timestamptz IS NULL OR to_at > $4) AND ($5::timestamptz IS NULL OR from_at < $5)
ORDER BY requested_at DESC, id DESC LIMIT $3`, nonNil(q.SIDs), nonNil(q.States), limit, nullTime(q.From), nullTime(q.To))
	if err != nil {
		return nil, err
	}
	out, err := pgx.CollectRows(rows, scanClip)
	if out == nil {
		out = []Clip{}
	}
	return out, err
}

func nullTime(t time.Time) *time.Time {
	if t.IsZero() {
		return nil
	}
	return &t
}

func nonNil(s []string) []string {
	if s == nil {
		return []string{}
	}
	return s
}

func (p PG) PutClip(ctx context.Context, c Clip) error {
	tag, err := p.DB.Exec(ctx, `UPDATE live_clips SET station_id = $2, keep = $3, state = $4, state_reason = $5, files = $6, sent = $7,
  bytes = $8, detail = $9, updated_at = $10 WHERE id = $1`, c.ID, c.StationID, c.Keep, c.State, c.StateReason, c.Files, c.Sent, c.Bytes,
		c.Detail, c.UpdatedAt)
	if err == nil && tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return err
}

func (p PG) KeptWindows(ctx context.Context, sid string) ([]wire.TimeSpan, error) {
	rows, err := p.DB.Query(ctx, `SELECT from_at, to_at FROM live_clips WHERE sid = $1 AND keep AND state <> 'cancelled' ORDER BY from_at`, sid)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(r pgx.CollectableRow) (wire.TimeSpan, error) {
		var w wire.TimeSpan
		err := r.Scan(&w.From, &w.To)
		return w, err
	})
}

const deletionCols = `id, sid, sha256, key, start_at, size, class, action, state, due_at, decided_at, done_at, by_actor, reason`

func scanDeletion(r pgx.CollectableRow) (Deletion, error) {
	var d Deletion
	err := r.Scan(&d.ID, &d.SID, &d.SHA256, &d.Key, &d.Start, &d.Size, &d.Class, &d.Action, &d.State, &d.DueAt, &d.DecidedAt,
		&d.DoneAt, &d.By, &d.Reason)
	d.Start, d.DueAt, d.DecidedAt = d.Start.UTC(), d.DueAt.UTC(), d.DecidedAt.UTC()
	return d, err
}

func (p PG) AddDeletion(ctx context.Context, d Deletion) (bool, error) {
	tag, err := p.DB.Exec(ctx, `INSERT INTO live_deletions (sid, sha256, key, start_at, size, class, action, state, due_at, decided_at, by_actor, reason)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) ON CONFLICT DO NOTHING`,
		d.SID, d.SHA256, d.Key, d.Start, d.Size, d.Class, d.Action, d.State, d.DueAt, d.DecidedAt, d.By, d.Reason)
	return tag.RowsAffected() == 1, err
}

func (p PG) Deletion(ctx context.Context, id int64) (Deletion, error) {
	rows, err := p.DB.Query(ctx, `SELECT `+deletionCols+` FROM live_deletions WHERE id = $1`, id)
	if err != nil {
		return Deletion{}, err
	}
	d, err := pgx.CollectExactlyOneRow(rows, scanDeletion)
	if errors.Is(err, pgx.ErrNoRows) {
		return Deletion{}, ErrNotFound
	}
	return d, err
}

func (p PG) Deletions(ctx context.Context, state string, limit int) ([]Deletion, error) {
	rows, err := p.DB.Query(ctx, `SELECT `+deletionCols+` FROM live_deletions WHERE $1 = 'all' OR state = $1
ORDER BY CASE WHEN state = 'pending' THEN due_at END, id DESC LIMIT $2`, state, limit)
	if err != nil {
		return nil, err
	}
	out, err := pgx.CollectRows(rows, scanDeletion)
	if out == nil {
		out = []Deletion{}
	}
	return out, err
}

func (p PG) DueDeletions(ctx context.Context, now time.Time, limit int) ([]Deletion, error) {
	rows, err := p.DB.Query(ctx, `SELECT `+deletionCols+` FROM live_deletions WHERE state = 'pending' AND due_at <= $1 ORDER BY due_at LIMIT $2`, now, limit)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, scanDeletion)
}

func (p PG) PutDeletion(ctx context.Context, d Deletion) error {
	tag, err := p.DB.Exec(ctx, `UPDATE live_deletions SET state = $2, done_at = $3, by_actor = $4, reason = $5 WHERE id = $1`,
		d.ID, d.State, d.DoneAt, d.By, d.Reason)
	if err == nil && tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return err
}

func (p PG) Mark(ctx context.Context, sid, action string) (time.Time, error) {
	var t time.Time
	err := p.DB.QueryRow(ctx, `SELECT through FROM live_retention_marks WHERE sid = $1 AND action = $2`, sid, action).Scan(&t)
	if errors.Is(err, pgx.ErrNoRows) {
		return time.Time{}, nil
	}
	return t.UTC(), err
}

func (p PG) SetMark(ctx context.Context, sid, action string, through time.Time) error {
	_, err := p.DB.Exec(ctx, `INSERT INTO live_retention_marks (sid, action, through) VALUES ($1, $2, $3)
ON CONFLICT (sid, action) DO UPDATE SET through = EXCLUDED.through`, sid, action, through)
	return err
}

// Exclusive holds a session advisory lock on one connection while fn runs.
func (p PG) Exclusive(ctx context.Context, name string, fn func(context.Context) error) (bool, error) {
	h := fnv.New64a()
	_, _ = h.Write([]byte("kaldera.recordings." + name))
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
