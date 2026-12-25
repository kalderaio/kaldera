package access

import (
	"context"
	"embed"
	"errors"
	"fmt"
	"io"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/openkaldera/kaldera/platform/internal/migrate"
)

//go:embed migrations/*.sql
var migrationFiles embed.FS

const (
	lockKeyAccess  = 0x63646e18 // "cdn" 18: migrations
	migrationTable = "access_schema_migrations"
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
	return migrate.Command(ctx, &migrate.PG{Pool: pool, Table: migrationTable, LockKey: lockKeyAccess}, ms, action, out)
}

type PGStore struct{ db *pgxpool.Pool }

// OpenPG: mode "auto" applies pending migrations, "check" refuses to start while any are pending.
func OpenPG(ctx context.Context, dsn, mode string) (*PGStore, error) {
	cfg, err := pgxpool.ParseConfig(dsn)
	if err != nil {
		return nil, err
	}
	return OpenPGConfig(ctx, cfg, mode)
}

func OpenPGConfig(ctx context.Context, cfg *pgxpool.Config, mode string) (*PGStore, error) {
	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		return nil, err
	}
	ms, err := Migrations()
	if err == nil {
		m := &migrate.PG{Pool: pool, Table: migrationTable, LockKey: lockKeyAccess}
		switch mode {
		case "", "auto":
			_, err = m.Up(ctx, ms)
		case "check":
			err = m.Check(ctx, ms)
		default:
			err = fmt.Errorf("access: migrate mode must be auto or check, not %q", mode)
		}
	}
	if err != nil {
		pool.Close()
		return nil, err
	}
	return &PGStore{db: pool}, nil
}

func (s *PGStore) Ping(ctx context.Context) error { return s.db.Ping(ctx) }
func (s *PGStore) Close()                         { s.db.Close() }

const cols = `id, subject, target, reason, fingerprint, serial, key_id, principal, issued_at, expires_at, revoked_at, revoked_by`

func scanGrant(r pgx.CollectableRow) (Grant, error) {
	var g Grant
	err := r.Scan(&g.ID, &g.Subject, &g.Target, &g.Reason, &g.Fingerprint, &g.Serial, &g.KeyID, &g.Principal,
		&g.IssuedAt, &g.ExpiresAt, &g.RevokedAt, &g.RevokedBy)
	g.IssuedAt, g.ExpiresAt = g.IssuedAt.UTC(), g.ExpiresAt.UTC()
	if g.RevokedAt != nil {
		t := g.RevokedAt.UTC()
		g.RevokedAt = &t
	}
	return g, err
}

func (s *PGStore) Create(ctx context.Context, g Grant) error {
	_, err := s.db.Exec(ctx, `INSERT INTO access_grants (`+cols+`) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
		g.ID, g.Subject, g.Target, g.Reason, g.Fingerprint, g.Serial, g.KeyID, g.Principal, g.IssuedAt, g.ExpiresAt, g.RevokedAt, g.RevokedBy)
	return err
}

func (s *PGStore) Get(ctx context.Context, id string) (Grant, error) {
	rows, err := s.db.Query(ctx, `SELECT `+cols+` FROM access_grants WHERE id = $1`, id)
	if err != nil {
		return Grant{}, err
	}
	g, err := pgx.CollectExactlyOneRow(rows, scanGrant)
	if errors.Is(err, pgx.ErrNoRows) {
		return Grant{}, ErrNotFound
	}
	return g, err
}

func (s *PGStore) List(ctx context.Context, f Filter, now time.Time) ([]Grant, error) {
	var where []string
	var args []any
	add := func(cond string, v ...any) {
		for _, x := range v {
			args = append(args, x)
			cond = strings.Replace(cond, "?", fmt.Sprintf("$%d", len(args)), 1)
		}
		where = append(where, cond)
	}
	if f.Active != nil {
		if *f.Active {
			add("revoked_at IS NULL AND expires_at > ?", now)
		} else {
			add("(revoked_at IS NOT NULL OR expires_at <= ?)", now)
		}
	}
	if f.Subject != "" {
		add("subject = ?", f.Subject)
	}
	if f.Target != "" {
		add("target = ?", f.Target)
	}
	if !f.Since.IsZero() {
		add("(issued_at >= ? OR expires_at > ?)", f.Since, f.Since)
	}
	q := `SELECT ` + cols + ` FROM access_grants`
	if len(where) > 0 {
		q += " WHERE " + strings.Join(where, " AND ")
	}
	q += " ORDER BY issued_at DESC, id DESC"
	if f.Limit > 0 {
		args = append(args, f.Limit)
		q += fmt.Sprintf(" LIMIT $%d", len(args))
	}
	rows, err := s.db.Query(ctx, q, args...)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, scanGrant)
}

func (s *PGStore) Revoke(ctx context.Context, id, by string, at time.Time) (Grant, error) {
	if _, err := s.db.Exec(ctx, `UPDATE access_grants SET revoked_at = $2, revoked_by = $3 WHERE id = $1 AND revoked_at IS NULL`, id, at, by); err != nil {
		return Grant{}, err
	}
	return s.Get(ctx, id)
}

func (s *PGStore) Revoked(ctx context.Context, after time.Time) ([]Grant, error) {
	rows, err := s.db.Query(ctx, `SELECT `+cols+` FROM access_grants WHERE revoked_at IS NOT NULL AND expires_at > $1`, after)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, scanGrant)
}

const sessionCols = `id, station, grant_id, subject, reason, hostname, created_at, until, ended_at, ended_by, joins, last_join_at,
	join_key_ids, cleaned_at`

func scanSession(r pgx.CollectableRow) (Session, error) {
	var s Session
	err := r.Scan(&s.ID, &s.Station, &s.GrantID, &s.Subject, &s.Reason, &s.Hostname, &s.CreatedAt, &s.Until, &s.EndedAt,
		&s.EndedBy, &s.Joins, &s.LastJoinAt, &s.JoinKeyIDs, &s.CleanedAt)
	s.CreatedAt, s.Until = s.CreatedAt.UTC(), s.Until.UTC()
	for _, p := range []**time.Time{&s.EndedAt, &s.LastJoinAt, &s.CleanedAt} {
		if *p != nil {
			t := (*p).UTC()
			*p = &t
		}
	}
	return s, err
}

func (s *PGStore) CreateSession(ctx context.Context, ss Session, now time.Time) error {
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock($1::int, hashtext($2))`, lockKeyAccess, ss.Station); err != nil {
		return err
	}
	var active bool
	if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM access_station_sessions WHERE station = $1 AND ended_at IS NULL AND until > $2)`,
		ss.Station, now).Scan(&active); err != nil {
		return err
	}
	if active {
		return ErrActiveSession
	}
	if ss.JoinKeyIDs == nil {
		ss.JoinKeyIDs = []string{}
	}
	if _, err := tx.Exec(ctx, `INSERT INTO access_station_sessions (`+sessionCols+`)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
		ss.ID, ss.Station, ss.GrantID, ss.Subject, ss.Reason, ss.Hostname, ss.CreatedAt, ss.Until, ss.EndedAt, ss.EndedBy,
		ss.Joins, ss.LastJoinAt, ss.JoinKeyIDs, ss.CleanedAt); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

func (s *PGStore) GetSession(ctx context.Context, id string) (Session, error) {
	rows, err := s.db.Query(ctx, `SELECT `+sessionCols+` FROM access_station_sessions WHERE id = $1`, id)
	if err != nil {
		return Session{}, err
	}
	ss, err := pgx.CollectExactlyOneRow(rows, scanSession)
	if errors.Is(err, pgx.ErrNoRows) {
		return Session{}, ErrNotFound
	}
	return ss, err
}

func (s *PGStore) ListSessions(ctx context.Context, f SessionFilter, now time.Time) ([]Session, error) {
	q := `SELECT ` + sessionCols + ` FROM access_station_sessions WHERE ($1 = '' OR station = $1)`
	args := []any{f.Station}
	if f.Active != nil {
		args = append(args, now)
		if *f.Active {
			q += ` AND ended_at IS NULL AND until > $2`
		} else {
			q += ` AND (ended_at IS NOT NULL OR until <= $2)`
		}
	}
	q += ` ORDER BY created_at DESC, id DESC`
	if f.Limit > 0 {
		args = append(args, f.Limit)
		q += fmt.Sprintf(" LIMIT $%d", len(args))
	}
	rows, err := s.db.Query(ctx, q, args...)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, scanSession)
}

func (s *PGStore) AddJoinKey(ctx context.Context, id, keyID string, at time.Time) (Session, error) {
	tag, err := s.db.Exec(ctx, `UPDATE access_station_sessions SET join_key_ids = array_append(join_key_ids, $2),
		joins = joins + 1, last_join_at = $3 WHERE id = $1 AND ended_at IS NULL AND until > $3`, id, keyID, at)
	if err != nil {
		return Session{}, err
	}
	ss, err := s.GetSession(ctx, id)
	if err == nil && tag.RowsAffected() == 0 {
		err = ErrSessionOver
	}
	return ss, err
}

func (s *PGStore) EndSession(ctx context.Context, id, by string, at time.Time) (Session, error) {
	if _, err := s.db.Exec(ctx, `UPDATE access_station_sessions SET ended_at = $2, ended_by = $3 WHERE id = $1 AND ended_at IS NULL`,
		id, at, by); err != nil {
		return Session{}, err
	}
	return s.GetSession(ctx, id)
}

func (s *PGStore) MarkCleaned(ctx context.Context, id string, at time.Time) error {
	_, err := s.db.Exec(ctx, `UPDATE access_station_sessions SET cleaned_at = $2 WHERE id = $1`, id, at)
	return err
}

func (s *PGStore) Uncleaned(ctx context.Context, now time.Time) ([]Session, error) {
	rows, err := s.db.Query(ctx, `SELECT `+sessionCols+` FROM access_station_sessions
		WHERE cleaned_at IS NULL AND (ended_at IS NOT NULL OR until <= $1)`, now)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, scanSession)
}
