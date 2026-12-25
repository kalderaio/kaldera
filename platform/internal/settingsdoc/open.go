package settingsdoc

import (
	"context"
	"fmt"
	"io"
	"io/fs"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/openkaldera/kaldera/platform/internal/migrate"
)

// Schema is a service database that holds settings documents: its embedded migrations and their bookkeeping.
type Schema struct {
	Files          fs.FS  // the migrations directory, NNNN_name.sql
	MigrationTable string // e.g. health_schema_migrations
	LockKey        int64
}

func (s Schema) migrations() ([]migrate.Migration, error) {
	ms, err := migrate.Load(s.Files, ".")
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

// Open connects and migrates: mode "auto" applies pending migrations, "check" refuses to start while any are
// pending (a migration Job applies them).
func (s Schema) Open(ctx context.Context, dsn, mode string) (*pgxpool.Pool, error) {
	pool, err := pgxpool.New(ctx, dsn)
	if err != nil {
		return nil, err
	}
	ms, err := s.migrations()
	if err == nil {
		m := &migrate.PG{Pool: pool, Table: s.MigrationTable, LockKey: s.LockKey}
		switch mode {
		case "", "auto":
			_, err = m.Up(ctx, ms)
		case "check":
			err = m.Check(ctx, ms)
		default:
			err = fmt.Errorf("migrate mode must be auto or check, not %q", mode)
		}
	}
	if err != nil {
		pool.Close()
		return nil, err
	}
	return pool, nil
}

// Command runs "migrate up|status|check" and returns the exit code.
func (s Schema) Command(ctx context.Context, dsn, action string, out io.Writer) int {
	pool, err := pgxpool.New(ctx, dsn)
	if err != nil {
		fmt.Fprintln(out, "connect:", err)
		return 1
	}
	defer pool.Close()
	ms, err := s.migrations()
	if err != nil {
		fmt.Fprintln(out, err)
		return 1
	}
	return migrate.Command(ctx, &migrate.PG{Pool: pool, Table: s.MigrationTable, LockKey: s.LockKey}, ms, action, out)
}
