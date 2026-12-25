package fleet

import (
	"context"
	"embed"
	"encoding/json"
	"errors"
	"fmt"
	"io"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/openkaldera/kaldera/platform/internal/migrate"
)

//go:embed migrations/*.sql
var migrationFiles embed.FS

const (
	lockKeyFleet   = 0x63646e16 // "cdn" 16: migrations
	lockKeyRollout = 0x63646e17 // rollout changes, among the replicas
	migrationTable = "fleet_schema_migrations"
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
	return migrate.Command(ctx, &migrate.PG{Pool: pool, Table: migrationTable, LockKey: lockKeyFleet}, ms, action, out)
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
		m := &migrate.PG{Pool: pool, Table: migrationTable, LockKey: lockKeyFleet}
		switch mode {
		case "", "auto":
			_, err = m.Up(ctx, ms)
		case "check":
			err = m.Check(ctx, ms)
		default:
			err = fmt.Errorf("fleet: migrate mode must be auto or check, not %q", mode)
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

const releaseCols = `flavor, version, platform, sha256, size, signature, uploaded_at, uploaded_by`

func scanRelease(r pgx.CollectableRow) (Release, error) {
	var x Release
	err := r.Scan(&x.Flavor, &x.Version, &x.Platform, &x.SHA256, &x.Size, &x.Signature, &x.UploadedAt, &x.UploadedBy)
	x.UploadedAt = x.UploadedAt.UTC()
	x.Name, x.URL = agentReleaseName(x.Flavor, x.Version, x.Platform), DownloadPath(x.Flavor, x.Version, x.Platform)
	return x, err
}

func (s *PGStore) Releases(ctx context.Context) ([]Release, error) {
	rows, err := s.db.Query(ctx, `SELECT `+releaseCols+` FROM fleet_releases ORDER BY uploaded_at DESC, flavor, version DESC, platform`)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, scanRelease)
}

func (s *PGStore) Release(ctx context.Context, flavor, version, platform string) (Release, error) {
	rows, err := s.db.Query(ctx, `SELECT `+releaseCols+` FROM fleet_releases WHERE flavor = $1 AND version = $2 AND platform = $3`, flavor, version, platform)
	if err != nil {
		return Release{}, err
	}
	r, err := pgx.CollectExactlyOneRow(rows, scanRelease)
	if errors.Is(err, pgx.ErrNoRows) {
		return Release{}, ErrNotFound
	}
	return r, err
}

func (s *PGStore) AddRelease(ctx context.Context, r Release) (Release, bool, error) {
	tag, err := s.db.Exec(ctx, `INSERT INTO fleet_releases (`+releaseCols+`) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
		ON CONFLICT (flavor, version, platform) DO NOTHING`, r.Flavor, r.Version, r.Platform, r.SHA256, r.Size, r.Signature, r.UploadedAt, r.UploadedBy)
	if err != nil {
		return Release{}, false, err
	}
	if tag.RowsAffected() == 1 {
		return r, true, nil
	}
	got, err := s.Release(ctx, r.Flavor, r.Version, r.Platform)
	return got, false, err
}

func (s *PGStore) DeleteRelease(ctx context.Context, flavor, version, platform string) error {
	tag, err := s.db.Exec(ctx, `DELETE FROM fleet_releases WHERE flavor = $1 AND version = $2 AND platform = $3`, flavor, version, platform)
	if err == nil && tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return err
}

const programCols = `name, version, platform, sha256, size, signature, command, uploaded_at, uploaded_by`

func scanProgramRelease(r pgx.CollectableRow) (ProgramRelease, error) {
	var x ProgramRelease
	var cmd []byte
	err := r.Scan(&x.Program, &x.Version, &x.Platform, &x.SHA256, &x.Size, &x.Signature, &cmd, &x.UploadedAt, &x.UploadedBy)
	if err == nil {
		err = json.Unmarshal(cmd, &x.Command)
	}
	x.UploadedAt = x.UploadedAt.UTC()
	x.Name, x.URL = programReleaseName(x.Program, x.Version, x.Platform), ProgramDownloadPath(x.Program, x.Version, x.Platform)
	return x, err
}

func (s *PGStore) ProgramReleases(ctx context.Context) ([]ProgramRelease, error) {
	rows, err := s.db.Query(ctx, `SELECT `+programCols+` FROM fleet_program_releases ORDER BY name, uploaded_at DESC, version DESC, platform`)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, scanProgramRelease)
}

func (s *PGStore) ProgramRelease(ctx context.Context, name, version, platform string) (ProgramRelease, error) {
	rows, err := s.db.Query(ctx, `SELECT `+programCols+` FROM fleet_program_releases WHERE name = $1 AND version = $2 AND platform = $3`,
		name, version, platform)
	if err != nil {
		return ProgramRelease{}, err
	}
	r, err := pgx.CollectExactlyOneRow(rows, scanProgramRelease)
	if errors.Is(err, pgx.ErrNoRows) {
		return ProgramRelease{}, ErrNotFound
	}
	return r, err
}

func (s *PGStore) AddProgramRelease(ctx context.Context, r ProgramRelease) (ProgramRelease, bool, error) {
	cmd, err := json.Marshal(r.Command)
	if err != nil {
		return ProgramRelease{}, false, err
	}
	tag, err := s.db.Exec(ctx, `INSERT INTO fleet_program_releases (`+programCols+`) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
		ON CONFLICT (name, version, platform) DO NOTHING`, r.Program, r.Version, r.Platform, r.SHA256, r.Size, r.Signature, cmd, r.UploadedAt, r.UploadedBy)
	if err != nil {
		return ProgramRelease{}, false, err
	}
	if tag.RowsAffected() == 1 {
		return r, true, nil
	}
	got, err := s.ProgramRelease(ctx, r.Program, r.Version, r.Platform)
	return got, false, err
}

func (s *PGStore) DeleteProgramRelease(ctx context.Context, name, version, platform string) error {
	tag, err := s.db.Exec(ctx, `DELETE FROM fleet_program_releases WHERE name = $1 AND version = $2 AND platform = $3`, name, version, platform)
	if err == nil && tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return err
}

func (s *PGStore) Rollouts(ctx context.Context) ([]*Rollout, error) {
	rows, err := s.db.Query(ctx, `SELECT doc FROM fleet_rollouts ORDER BY created_at DESC, id DESC`)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(r pgx.CollectableRow) (*Rollout, error) {
		var b []byte
		if err := r.Scan(&b); err != nil {
			return nil, err
		}
		return decodeRollout(b)
	})
}

func (s *PGStore) Rollout(ctx context.Context, id string) (*Rollout, error) {
	var b []byte
	err := s.db.QueryRow(ctx, `SELECT doc FROM fleet_rollouts WHERE id = $1`, id).Scan(&b)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	return decodeRollout(b)
}

func (s *PGStore) PutRollout(ctx context.Context, r *Rollout) error {
	doc, err := encodeRollout(r)
	if err != nil {
		return err
	}
	_, err = s.db.Exec(ctx, `INSERT INTO fleet_rollouts (id, version, state, created_at, doc) VALUES ($1, $2, $3, $4, $5)
		ON CONFLICT (id) DO UPDATE SET state = EXCLUDED.state, doc = EXCLUDED.doc`, r.ID, r.Version, r.State, r.CreatedAt, doc)
	var pe *pgconn.PgError
	if errors.As(err, &pe) && pe.Code == "23505" && pe.ConstraintName == "fleet_rollouts_one_active" {
		return ErrConflict
	}
	return err
}

// Locked holds a transaction-scoped advisory lock while fn runs; fn's own queries use other connections.
func (s *PGStore) Locked(ctx context.Context, fn func(context.Context) error) error {
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(context.Background()) //nolint:errcheck // commit below, or nothing was written
	if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock($1)`, lockKeyRollout); err != nil {
		return err
	}
	if err := fn(ctx); err != nil {
		return err
	}
	return tx.Commit(ctx)
}
