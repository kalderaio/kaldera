package live

import (
	"context"
	"embed"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/openkaldera/kaldera/platform/internal/migrate"
)

//go:embed migrations/*.sql
var migrationFiles embed.FS

const (
	lockKeyLive    = 0x63646e15 // "cdn" 15: migrations
	migrationTable = "live_schema_migrations"
)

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
	return migrate.Command(ctx, &migrate.PG{Pool: pool, Table: migrationTable, LockKey: lockKeyLive}, ms, action, out)
}

type PGStore struct{ db *pgxpool.Pool }

// OpenPG: mode "auto" applies pending migrations, "check" refuses to start while any are pending.
func OpenPG(ctx context.Context, dsn, mode string) (*PGStore, error) {
	pool, err := pgxpool.New(ctx, dsn)
	if err != nil {
		return nil, err
	}
	ms, err := Migrations()
	if err == nil {
		m := &migrate.PG{Pool: pool, Table: migrationTable, LockKey: lockKeyLive}
		switch mode {
		case "", "auto":
			_, err = m.Up(ctx, ms)
		case "check":
			err = m.Check(ctx, ms)
		default:
			err = fmt.Errorf("live: migrate mode must be auto or check, not %q", mode)
		}
	}
	if err != nil {
		pool.Close()
		return nil, err
	}
	return &PGStore{db: pool}, nil
}

// Pool is shared with the recordings tables, which live in this service's database.
func (p *PGStore) Pool() *pgxpool.Pool { return p.db }

func (s *PGStore) Ping(ctx context.Context) error { return s.db.Ping(ctx) }

const cols = `id, site_id, asset_id, label, source_url, username, password_sealed, transport, updated_at, updated_by,
	sub_source_url, warm, jitter_ms, hls, still_sid`

func scanFeed(r pgx.CollectableRow) (Feed, error) {
	var f Feed
	err := r.Scan(&f.ID, &f.SiteID, &f.AssetID, &f.Label, &f.SourceURL, &f.Username, &f.Password, &f.Transport, &f.UpdatedAt, &f.UpdatedBy,
		&f.SubSourceURL, &f.Warm, &f.JitterMs, &f.HLS, &f.StillSID)
	return f, err
}

func (s *PGStore) List(ctx context.Context) ([]Feed, error) {
	rows, err := s.db.Query(ctx, `SELECT `+cols+` FROM live_feeds ORDER BY id`)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, scanFeed)
}

func (s *PGStore) Get(ctx context.Context, id string) (Feed, error) {
	rows, err := s.db.Query(ctx, `SELECT `+cols+` FROM live_feeds WHERE id = $1`, id)
	if err != nil {
		return Feed{}, err
	}
	f, err := pgx.CollectExactlyOneRow(rows, scanFeed)
	if errors.Is(err, pgx.ErrNoRows) {
		return Feed{}, ErrNotFound
	}
	return f, err
}

func (s *PGStore) Put(ctx context.Context, f Feed) error {
	_, err := s.db.Exec(ctx, `INSERT INTO live_feeds (`+cols+`) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
		ON CONFLICT (id) DO UPDATE SET site_id = $2, asset_id = $3, label = $4, source_url = $5, username = $6,
		password_sealed = $7, transport = $8, updated_at = $9, updated_by = $10, sub_source_url = $11, warm = $12,
		jitter_ms = $13, hls = $14, still_sid = $15`,
		f.ID, f.SiteID, f.AssetID, f.Label, f.SourceURL, f.Username, f.Password, f.Transport, f.UpdatedAt, f.UpdatedBy,
		f.SubSourceURL, f.Warm, f.JitterMs, f.HLS, f.StillSID)
	return err
}

func (s *PGStore) Settings(ctx context.Context) (Settings, error) {
	st := DefaultSettings()
	var doc []byte
	err := s.db.QueryRow(ctx, `SELECT doc FROM live_settings WHERE id = 1`).Scan(&doc)
	if errors.Is(err, pgx.ErrNoRows) {
		return st, nil
	}
	if err != nil {
		return Settings{}, err
	}
	return st, json.Unmarshal(doc, &st)
}

func (s *PGStore) PutSettings(ctx context.Context, st Settings) error {
	doc, err := json.Marshal(st)
	if err != nil {
		return err
	}
	at := time.Now().UTC()
	if st.UpdatedAt != nil {
		at = *st.UpdatedAt
	}
	_, err = s.db.Exec(ctx, `INSERT INTO live_settings (id, doc, updated_at, updated_by) VALUES (1, $1, $2, $3)
		ON CONFLICT (id) DO UPDATE SET doc = $1, updated_at = $2, updated_by = $3`, doc, at, st.UpdatedBy)
	return err
}

func (s *PGStore) AddSession(ctx context.Context, x Session) error {
	if _, err := s.db.Exec(ctx, `INSERT INTO live_sessions (feed_id, at, transport, stream, warm, first_frame_ms, duration_ms,
		stalls, freeze_ms, rtt_ms, fps, width, height, keyframe_ms) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
		x.FeedID, x.At, x.Transport, x.Stream, x.Warm, x.FirstFrameMs, x.DurationMs, x.Stalls, x.FreezeMs, x.RTTMs, x.FPS,
		x.Width, x.Height, x.KeyframeMs); err != nil {
		return err
	}
	_, err := s.db.Exec(ctx, `DELETE FROM live_sessions WHERE at < $1`, x.At.Add(-SessionKeep))
	return err
}

func (s *PGStore) Sessions(ctx context.Context, since time.Time) ([]Session, error) {
	rows, err := s.db.Query(ctx, `SELECT feed_id, at, transport, stream, warm, first_frame_ms, duration_ms, stalls, freeze_ms,
		rtt_ms, fps, width, height, keyframe_ms FROM live_sessions WHERE at >= $1 ORDER BY at`, since)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(r pgx.CollectableRow) (Session, error) {
		var x Session
		err := r.Scan(&x.FeedID, &x.At, &x.Transport, &x.Stream, &x.Warm, &x.FirstFrameMs, &x.DurationMs, &x.Stalls, &x.FreezeMs,
			&x.RTTMs, &x.FPS, &x.Width, &x.Height, &x.KeyframeMs)
		return x, err
	})
}

func (s *PGStore) Delete(ctx context.Context, id string) error {
	tag, err := s.db.Exec(ctx, `DELETE FROM live_feeds WHERE id = $1`, id)
	if err == nil && tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return err
}
