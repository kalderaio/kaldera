package migrate

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"os"
	"regexp"
	"time"
)

// CHExecer is the part of the ClickHouse client the migrator needs.
type CHExecer interface {
	Exec(ctx context.Context, sql string) error
	Query(ctx context.Context, sql string, params map[string]string) ([]byte, error)
}

// CH applies migrations to ClickHouse.
//
// ClickHouse has no transactions and no advisory locks. So every statement must be idempotent (Lint enforces
// IF NOT EXISTS), statements run one at a time, and the migration is recorded only after all of them succeed.
// A crash part-way through is completed by the next run. Run Up from one process at a time: the projector
// in development, a migration Job in production.
type CH struct {
	DB    CHExecer
	Table string
}

func (c *CH) table() (string, error) {
	t := c.Table
	if t == "" {
		t = "schema_migrations"
	}
	if !identRe.MatchString(t) {
		return "", fmt.Errorf("migrate: invalid table name %q", t)
	}
	return t, nil
}

func (c *CH) applied(ctx context.Context, t string) ([]Applied, error) {
	out, err := c.DB.Query(ctx, `SELECT version, name, checksum FROM `+t+` FINAL ORDER BY version`, nil)
	if err != nil {
		return nil, err
	}
	var res []Applied
	sc := bufio.NewScanner(bytes.NewReader(out))
	for sc.Scan() {
		if len(bytes.TrimSpace(sc.Bytes())) == 0 {
			continue
		}
		var row struct {
			Version  int    `json:"version"`
			Name     string `json:"name"`
			Checksum string `json:"checksum"`
		}
		if err := json.Unmarshal(sc.Bytes(), &row); err != nil {
			return nil, fmt.Errorf("migrate: read %s: %w", t, err)
		}
		res = append(res, Applied{Version: row.Version, Name: row.Name, Checksum: row.Checksum})
	}
	return res, sc.Err()
}

func (c *CH) ensure(ctx context.Context, t string) error {
	return c.DB.Exec(ctx, `CREATE TABLE IF NOT EXISTS `+t+` (
		version    UInt32,
		name       String,
		checksum   String,
		applied_at DateTime64(3, 'UTC') DEFAULT now64(3),
		applied_by String
	) ENGINE = ReplacingMergeTree(applied_at) ORDER BY version`)
}

// Status reports applied and pending migrations. It creates the bookkeeping table if needed.
func (c *CH) Status(ctx context.Context, files []Migration) (Status, error) {
	t, err := c.table()
	if err != nil {
		return Status{}, err
	}
	if err := c.ensure(ctx, t); err != nil {
		return Status{}, err
	}
	a, err := c.applied(ctx, t)
	if err != nil {
		return Status{}, err
	}
	return Compare(files, a), nil
}

// Check returns an error if migrations are pending or an applied one changed.
func (c *CH) Check(ctx context.Context, files []Migration) error {
	st, err := c.Status(ctx, files)
	if err != nil {
		return err
	}
	return st.Err(true)
}

var hostRe = regexp.MustCompile(`[^A-Za-z0-9._-]`)

// Up applies every pending migration in order and returns the versions applied.
func (c *CH) Up(ctx context.Context, files []Migration) ([]int, error) {
	for _, m := range files {
		if err := Lint(m, ClickHouse); err != nil {
			return nil, err
		}
	}
	st, err := c.Status(ctx, files)
	if err != nil {
		return nil, err
	}
	if err := st.Err(false); err != nil {
		return nil, err
	}
	t, _ := c.table()
	host, _ := os.Hostname()
	host = hostRe.ReplaceAllString(host, "_")
	var done []int
	for _, m := range st.Pending {
		start := time.Now()
		for _, s := range SplitStatements(m.SQL) {
			if err := c.DB.Exec(ctx, s); err != nil {
				return done, fmt.Errorf("migrate: %04d_%s: %w", m.Version, m.Name, err)
			}
		}
		// Name and checksum come from Load, which restricts them to [a-z0-9_] and hex.
		ins := fmt.Sprintf(`INSERT INTO %s (version, name, checksum, applied_by) VALUES (%d, '%s', '%s', '%s')`,
			t, m.Version, m.Name, m.Checksum, host)
		if err := c.DB.Exec(ctx, ins); err != nil {
			return done, fmt.Errorf("migrate: record %04d_%s: %w", m.Version, m.Name, err)
		}
		done = append(done, m.Version)
		slog.Info("migrate: applied", "table", t, "version", m.Version, "name", m.Name, "took", time.Since(start).Round(time.Millisecond))
	}
	return done, nil
}
