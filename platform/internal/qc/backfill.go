package qc

import (
	"context"
	"errors"
	"sort"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Backfill states.
const (
	BackfillQueued    = "queued"
	BackfillRunning   = "running"
	BackfillDone      = "done"
	BackfillCancelled = "cancelled"
	BackfillFailed    = "failed"
)

// BackfillJob computes the noise PSD segments missing from qc_psd over [From, To) from the archive, channel by
// channel. Cursor and CursorAt are the channel in progress and where its next chunk starts.
type BackfillJob struct {
	ID           int64      `json:"id"`
	Days         int        `json:"days"`
	From         time.Time  `json:"from"`
	To           time.Time  `json:"to"`
	State        string     `json:"state"`
	RequestedBy  string     `json:"requested_by"`
	RequestedAt  time.Time  `json:"requested_at"`
	StartedAt    *time.Time `json:"started_at,omitempty"`
	FinishedAt   *time.Time `json:"finished_at,omitempty"`
	Channels     int        `json:"channels"`
	ChannelsDone int        `json:"channels_done"`
	Cursor       string     `json:"cursor,omitempty"`
	CursorAt     *time.Time `json:"cursor_at,omitempty"`
	Segments     int64      `json:"segments"`
	Error        string     `json:"error,omitempty"`
}

// Active reports whether the job still has to run.
func (j BackfillJob) Active() bool { return j.State == BackfillQueued || j.State == BackfillRunning }

// ErrBackfillActive is Create's answer while another backfill is queued or running.
var ErrBackfillActive = errors.New("a noise backfill is already queued or running")

// BackfillStore keeps the jobs where every replica sees them. Save writes a job's progress and state only while it is
// still active, and reports false when it no longer is (an operator cancelled it).
type BackfillStore interface {
	Create(ctx context.Context, j BackfillJob) (BackfillJob, error)
	Active(ctx context.Context) (*BackfillJob, error)
	Recent(ctx context.Context, n int) ([]BackfillJob, error)
	Save(ctx context.Context, j BackfillJob) (bool, error)
	Cancel(ctx context.Context, id int64, at time.Time) (bool, error)
}

// PGBackfills is the store in QC's database (qc_psd_backfill).
type PGBackfills struct{ Pool *pgxpool.Pool }

const backfillCols = `id, days, from_ts, to_ts, state, requested_by, requested_at, started_at, finished_at, channels,
	channels_done, cursor_sid, cursor_at, segments, error`

func scanBackfill(row pgx.Row) (BackfillJob, error) {
	var j BackfillJob
	err := row.Scan(&j.ID, &j.Days, &j.From, &j.To, &j.State, &j.RequestedBy, &j.RequestedAt, &j.StartedAt, &j.FinishedAt,
		&j.Channels, &j.ChannelsDone, &j.Cursor, &j.CursorAt, &j.Segments, &j.Error)
	return j, err
}

func (p *PGBackfills) Create(ctx context.Context, j BackfillJob) (BackfillJob, error) {
	out, err := scanBackfill(p.Pool.QueryRow(ctx, `INSERT INTO qc_psd_backfill (days, from_ts, to_ts, state, requested_by)
		VALUES ($1, $2, $3, $4, $5) RETURNING `+backfillCols, j.Days, j.From, j.To, BackfillQueued, j.RequestedBy))
	var pe *pgconn.PgError
	if errors.As(err, &pe) && pe.Code == "23505" {
		return out, ErrBackfillActive
	}
	return out, err
}

func (p *PGBackfills) Active(ctx context.Context) (*BackfillJob, error) {
	j, err := scanBackfill(p.Pool.QueryRow(ctx, `SELECT `+backfillCols+` FROM qc_psd_backfill
		WHERE state IN ('queued', 'running') ORDER BY id LIMIT 1`))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &j, nil
}

func (p *PGBackfills) Recent(ctx context.Context, n int) ([]BackfillJob, error) {
	rows, err := p.Pool.Query(ctx, `SELECT `+backfillCols+` FROM qc_psd_backfill ORDER BY id DESC LIMIT $1`, n)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []BackfillJob{}
	for rows.Next() {
		j, err := scanBackfill(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, j)
	}
	return out, rows.Err()
}

func (p *PGBackfills) Save(ctx context.Context, j BackfillJob) (bool, error) {
	tag, err := p.Pool.Exec(ctx, `UPDATE qc_psd_backfill SET state = $2, started_at = $3, finished_at = $4, channels = $5,
		channels_done = $6, cursor_sid = $7, cursor_at = $8, segments = $9, error = $10
		WHERE id = $1 AND state IN ('queued', 'running')`,
		j.ID, j.State, j.StartedAt, j.FinishedAt, j.Channels, j.ChannelsDone, j.Cursor, j.CursorAt, j.Segments, j.Error)
	if err != nil {
		return false, err
	}
	return tag.RowsAffected() == 1, nil
}

func (p *PGBackfills) Cancel(ctx context.Context, id int64, at time.Time) (bool, error) {
	tag, err := p.Pool.Exec(ctx, `UPDATE qc_psd_backfill SET state = 'cancelled', finished_at = $2
		WHERE id = $1 AND state IN ('queued', 'running')`, id, at)
	if err != nil {
		return false, err
	}
	return tag.RowsAffected() == 1, nil
}

// MemoryBackfills keeps the jobs in this process (development without QC_DATABASE_URL, tests).
type MemoryBackfills struct {
	mu   sync.Mutex
	jobs []BackfillJob
}

func (m *MemoryBackfills) Create(_ context.Context, j BackfillJob) (BackfillJob, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, x := range m.jobs {
		if x.Active() {
			return BackfillJob{}, ErrBackfillActive
		}
	}
	j.ID, j.State = int64(len(m.jobs)+1), BackfillQueued
	if j.RequestedAt.IsZero() {
		j.RequestedAt = time.Now().UTC()
	}
	m.jobs = append(m.jobs, j)
	return j, nil
}

func (m *MemoryBackfills) Active(context.Context) (*BackfillJob, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, x := range m.jobs {
		if x.Active() {
			return &x, nil
		}
	}
	return nil, nil
}

func (m *MemoryBackfills) Recent(_ context.Context, n int) ([]BackfillJob, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := append([]BackfillJob{}, m.jobs...)
	sort.Slice(out, func(i, j int) bool { return out[i].ID > out[j].ID })
	if len(out) > n {
		out = out[:n]
	}
	return out, nil
}

func (m *MemoryBackfills) Save(_ context.Context, j BackfillJob) (bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	for i, x := range m.jobs {
		if x.ID == j.ID {
			if !x.Active() {
				return false, nil
			}
			j.RequestedBy, j.RequestedAt, j.Days, j.From, j.To = x.RequestedBy, x.RequestedAt, x.Days, x.From, x.To
			m.jobs[i] = j
			return true, nil
		}
	}
	return false, nil
}

func (m *MemoryBackfills) Cancel(_ context.Context, id int64, at time.Time) (bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	for i, x := range m.jobs {
		if x.ID == id && x.Active() {
			m.jobs[i].State, m.jobs[i].FinishedAt = BackfillCancelled, &at
			return true, nil
		}
	}
	return false, nil
}
