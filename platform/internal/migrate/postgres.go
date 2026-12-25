package migrate

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"regexp"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// PG applies migrations to PostgreSQL.
type PG struct {
	Pool *pgxpool.Pool
	// Table records applied migrations. Use one table per service when services share a database.
	Table string
	// LockKey identifies the advisory lock. Use a different key per service.
	LockKey int64
	// LockWait is how long Up waits for another migrator before giving up with ErrLocked.
	LockWait time.Duration
	// LockTimeout bounds how long a statement waits for a table lock (SET LOCAL lock_timeout). A migration that
	// cannot get its lock fails and rolls back instead of queueing live traffic behind it.
	LockTimeout time.Duration
	// StatementTimeout bounds each statement (SET LOCAL statement_timeout).
	StatementTimeout time.Duration
}

var identRe = regexp.MustCompile(`^[a-z_][a-z0-9_]{0,62}$`)

func (p *PG) defaults() error {
	if p.Table == "" {
		p.Table = "schema_migrations"
	}
	if !identRe.MatchString(p.Table) {
		return fmt.Errorf("migrate: invalid table name %q", p.Table)
	}
	if p.LockWait <= 0 {
		p.LockWait = 2 * time.Minute
	}
	if p.LockTimeout <= 0 {
		p.LockTimeout = 5 * time.Second
	}
	if p.StatementTimeout <= 0 {
		p.StatementTimeout = 10 * time.Minute
	}
	return nil
}

func (p *PG) ensureTable(ctx context.Context, c *pgx.Conn) error {
	_, err := c.Exec(ctx, `CREATE TABLE IF NOT EXISTS `+p.Table+` (
		version     INTEGER PRIMARY KEY,
		name        TEXT NOT NULL,
		checksum    TEXT NOT NULL,
		applied_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
		duration_ms INTEGER NOT NULL,
		applied_by  TEXT NOT NULL
	)`)
	return err
}

func (p *PG) applied(ctx context.Context, q interface {
	Query(context.Context, string, ...any) (pgx.Rows, error)
}) ([]Applied, error) {
	rows, err := q.Query(ctx, `SELECT version, name, checksum FROM `+p.Table+` ORDER BY version`)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(r pgx.CollectableRow) (Applied, error) {
		var a Applied
		err := r.Scan(&a.Version, &a.Name, &a.Checksum)
		return a, err
	})
}

// Status reports what is applied and what is pending, without changing anything.
func (p *PG) Status(ctx context.Context, files []Migration) (Status, error) {
	if err := p.defaults(); err != nil {
		return Status{}, err
	}
	var exists bool
	if err := p.Pool.QueryRow(ctx, `SELECT to_regclass($1) IS NOT NULL`, p.Table).Scan(&exists); err != nil {
		return Status{}, err
	}
	if !exists {
		return Compare(files, nil), nil
	}
	a, err := p.applied(ctx, p.Pool)
	if err != nil {
		return Status{}, err
	}
	return Compare(files, a), nil
}

// Check returns an error if the database lacks migrations this binary needs, or if an applied migration
// changed. A database ahead of the binary is accepted (rolling deploys), with a warning.
func (p *PG) Check(ctx context.Context, files []Migration) error {
	st, err := p.Status(ctx, files)
	if err != nil {
		return err
	}
	if len(st.Ahead) > 0 {
		slog.Warn("migrate: database is ahead of this binary; running under expand-and-contract rules", "table", p.Table, "db_version", st.Current)
	}
	return st.Err(true)
}

// Up applies every pending migration in order, under the advisory lock. It returns the versions applied.
func (p *PG) Up(ctx context.Context, files []Migration) ([]int, error) {
	if err := p.defaults(); err != nil {
		return nil, err
	}
	for _, m := range files {
		if err := Lint(m, Postgres); err != nil {
			return nil, err
		}
	}
	conn, err := p.Pool.Acquire(ctx)
	if err != nil {
		return nil, err
	}
	defer conn.Release()
	c := conn.Conn()

	if err := p.lock(ctx, c); err != nil {
		return nil, err
	}
	defer func() {
		uctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		if _, err := c.Exec(uctx, `SELECT pg_advisory_unlock($1)`, p.LockKey); err != nil {
			slog.Error("migrate: unlock failed; the lock ends with the connection", "err", err)
			conn.Hijack().Close(uctx) // do not return a connection that may still hold the lock
		}
	}()

	if err := p.ensureTable(ctx, c); err != nil {
		return nil, err
	}
	applied, err := p.applied(ctx, c)
	if err != nil {
		return nil, err
	}
	st := Compare(files, applied)
	if err := st.Err(false); err != nil {
		return nil, err
	}
	host, _ := os.Hostname()
	var done []int
	for _, m := range st.Pending {
		start := time.Now()
		if err := p.apply(ctx, c, m, host); err != nil {
			return done, fmt.Errorf("migrate: %04d_%s: %w", m.Version, m.Name, err)
		}
		done = append(done, m.Version)
		slog.Info("migrate: applied", "table", p.Table, "version", m.Version, "name", m.Name, "took", time.Since(start).Round(time.Millisecond))
	}
	return done, nil
}

func (p *PG) lock(ctx context.Context, c *pgx.Conn) error {
	deadline := time.Now().Add(p.LockWait)
	for {
		var ok bool
		if err := c.QueryRow(ctx, `SELECT pg_try_advisory_lock($1)`, p.LockKey).Scan(&ok); err != nil {
			return err
		}
		if ok {
			return nil
		}
		if time.Now().After(deadline) {
			return fmt.Errorf("%w (key %d) after %s", ErrLocked, p.LockKey, p.LockWait)
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(500 * time.Millisecond):
		}
	}
}

func (p *PG) apply(ctx context.Context, c *pgx.Conn, m Migration, host string) error {
	start := time.Now()
	ins := `INSERT INTO ` + p.Table + ` (version, name, checksum, duration_ms, applied_by) VALUES ($1, $2, $3, $4, $5)`

	if m.NoTx {
		// Statements run one by one, each in its own implicit transaction. They are idempotent by lint, so a
		// partial run is completed by the next run.
		if _, err := c.Exec(ctx, fmt.Sprintf("SET lock_timeout = '%dms'", p.LockTimeout.Milliseconds())); err != nil {
			return err
		}
		if _, err := c.Exec(ctx, fmt.Sprintf("SET statement_timeout = '%dms'", p.StatementTimeout.Milliseconds())); err != nil {
			return err
		}
		defer c.Exec(context.Background(), "RESET lock_timeout; RESET statement_timeout")
		for _, s := range SplitStatements(m.SQL) {
			if _, err := c.Exec(ctx, s); err != nil {
				return err
			}
		}
		_, err := c.Exec(ctx, ins, m.Version, m.Name, m.Checksum, time.Since(start).Milliseconds(), host)
		return err
	}

	tx, err := c.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(context.Background()) // no-op after Commit
	if _, err := tx.Exec(ctx, fmt.Sprintf("SET LOCAL lock_timeout = '%dms'", p.LockTimeout.Milliseconds())); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, fmt.Sprintf("SET LOCAL statement_timeout = '%dms'", p.StatementTimeout.Milliseconds())); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, m.SQL); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, ins, m.Version, m.Name, m.Checksum, time.Since(start).Milliseconds(), host); err != nil {
		return err
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	return nil
}

// IsLockTimeout reports whether err is Postgres refusing to wait for a lock (SQLSTATE 55P03).
func IsLockTimeout(err error) bool {
	var pe interface{ SQLState() string }
	return errors.As(err, &pe) && pe.SQLState() == "55P03"
}
