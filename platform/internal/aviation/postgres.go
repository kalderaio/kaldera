package aviation

import (
	"context"
	"embed"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/openkaldera/kaldera/platform/internal/migrate"
)

//go:embed migrations/*.sql
var migrationFiles embed.FS

const (
	lockKeyMigrate = 0x61766930 // migrations
	lockKeyWrite   = 0x61766931 // every change, among the replicas
	migrationTable = "aviation_schema_migrations"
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
	return migrate.Command(ctx, &migrate.PG{Pool: pool, Table: migrationTable, LockKey: lockKeyMigrate}, ms, action, out)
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
		m := &migrate.PG{Pool: pool, Table: migrationTable, LockKey: lockKeyMigrate}
		switch mode {
		case "", "auto":
			_, err = m.Up(ctx, ms)
		case "check":
			err = m.Check(ctx, ms)
		default:
			err = fmt.Errorf("aviation: migrate mode must be auto or check, not %q", mode)
		}
	}
	if err != nil {
		pool.Close()
		return nil, err
	}
	return &PGStore{db: pool}, nil
}

func (p *PGStore) Close() { p.db.Close() }

func (p *PGStore) Ping(ctx context.Context) error { return p.db.Ping(ctx) }

func (p *PGStore) Read(ctx context.Context, fn func(tx) error) error {
	return p.run(ctx, pgx.TxOptions{AccessMode: pgx.ReadOnly, IsoLevel: pgx.RepeatableRead}, false, fn)
}

func (p *PGStore) Write(ctx context.Context, fn func(tx) error) error {
	return p.run(ctx, pgx.TxOptions{}, true, fn)
}

func (p *PGStore) run(ctx context.Context, opts pgx.TxOptions, write bool, fn func(tx) error) error {
	t, err := p.db.BeginTx(ctx, opts)
	if err != nil {
		return storeError{err}
	}
	// Rolls back on an error and on a panic (a refused request, a storage failure), which then goes on up.
	defer t.Rollback(context.Background())
	if write {
		if _, err := t.Exec(ctx, "SELECT pg_advisory_xact_lock($1)", lockKeyWrite); err != nil {
			return storeError{err}
		}
	}
	if err := fn(&pgTx{ctx: ctx, tx: t, write: write}); err != nil {
		return err
	}
	if err := t.Commit(ctx); err != nil {
		return storeError{err}
	}
	return nil
}

type pgTx struct {
	ctx   context.Context
	tx    pgx.Tx
	write bool
}

func (t *pgTx) get(k kind, id string, out any) bool {
	var b []byte
	err := t.tx.QueryRow(t.ctx, "SELECT doc FROM "+k.table+" WHERE id = $1", id).Scan(&b)
	if err == pgx.ErrNoRows {
		return false
	}
	if err != nil {
		panic(storeError{err})
	}
	mustUnmarshal(b, out)
	return true
}

func (t *pgTx) list(k kind, q query, out any) {
	var conds []string
	var args []any
	for _, c := range k.cols {
		if v, ok := q.where[c]; ok {
			args = append(args, v)
			conds = append(conds, fmt.Sprintf("%s = $%d", c, len(args)))
		}
	}
	if q.before != "" && k.order != "" {
		args = append(args, q.before)
		conds = append(conds, fmt.Sprintf("%s < $%d", k.order, len(args)))
	}
	sql := "SELECT doc FROM " + k.table
	if len(conds) > 0 {
		sql += " WHERE " + strings.Join(conds, " AND ")
	}
	if k.order != "" {
		sql += " ORDER BY " + k.order + " DESC"
	}
	if q.limit > 0 {
		sql += fmt.Sprintf(" LIMIT %d", q.limit)
	}
	rows, err := t.tx.Query(t.ctx, sql, args...)
	if err != nil {
		panic(storeError{err})
	}
	defer rows.Close()
	var raw []json.RawMessage
	for rows.Next() {
		var b []byte
		if err := rows.Scan(&b); err != nil {
			panic(storeError{err})
		}
		raw = append(raw, b)
	}
	if err := rows.Err(); err != nil {
		panic(storeError{err})
	}
	b, _ := json.Marshal(raw)
	mustUnmarshal(b, out)
}

func (t *pgTx) put(k kind, id string, v any) {
	b, err := json.Marshal(v)
	if err != nil {
		panic(storeError{err})
	}
	idx := k.index(v)
	cols := []string{"id", "doc"}
	args := []any{id, b}
	sets := []string{"doc = EXCLUDED.doc", "updated_at = now()"}
	for _, c := range k.cols {
		cols = append(cols, c)
		args = append(args, idx[c])
		sets = append(sets, c+" = EXCLUDED."+c)
	}
	marks := make([]string, len(args))
	for i := range args {
		marks[i] = fmt.Sprintf("$%d", i+1)
	}
	sql := fmt.Sprintf("INSERT INTO %s (%s) VALUES (%s) ON CONFLICT (id) DO UPDATE SET %s", k.table, strings.Join(cols, ", "),
		strings.Join(marks, ", "), strings.Join(sets, ", "))
	if _, err := t.tx.Exec(t.ctx, sql, args...); err != nil {
		panic(storeError{frozenErr(err)})
	}
}

func (t *pgTx) del(k kind, ids ...string) {
	if len(ids) == 0 {
		return
	}
	if _, err := t.tx.Exec(t.ctx, "DELETE FROM "+k.table+" WHERE id = ANY($1)", ids); err != nil {
		panic(storeError{frozenErr(err)})
	}
}

// frozenErr marks the refusal of the immutability triggers, so it reads the same as the memory store's.
func frozenErr(err error) error {
	var pe *pgconn.PgError
	if errors.As(err, &pe) && pe.Code == "55000" {
		return fmt.Errorf("%s: %w", pe.Message, errFrozen)
	}
	return err
}
