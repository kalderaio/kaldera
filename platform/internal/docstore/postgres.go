package docstore

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/openkaldera/kaldera/platform/internal/migrate"
)

// Schema is a service's database: its migrations, in the directory "migrations" of Files, and its two advisory locks.
// The locks' keys must differ from every other service's.
type Schema struct {
	Service     string
	Files       fs.FS
	MigrateLock int64
	// WriteLock is held by every write, among all replicas.
	WriteLock int64
}

// MigrationTable records the migrations that have run.
func (s Schema) MigrationTable() string { return s.Service + "_schema_migrations" }

func (s Schema) migrations() ([]migrate.Migration, error) {
	ms, err := migrate.Load(s.Files, "migrations")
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

func (s Schema) migrator(pool *pgxpool.Pool) *migrate.PG {
	return &migrate.PG{Pool: pool, Table: s.MigrationTable(), LockKey: s.MigrateLock}
}

// MigrateCommand runs a service's "migrate <action>" command and returns its exit code.
func (s Schema) MigrateCommand(ctx context.Context, dsn, action string, out io.Writer) int {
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
	return migrate.Command(ctx, s.migrator(pool), ms, action, out)
}

// Open connects to the database. Mode "auto" (or "") applies pending migrations; "check" refuses to start while any
// are pending.
func (s Schema) Open(ctx context.Context, dsn, mode string) (*Postgres, error) {
	pool, err := pgxpool.New(ctx, dsn)
	if err != nil {
		return nil, err
	}
	if err := s.prepare(ctx, pool, mode); err != nil {
		pool.Close()
		return nil, err
	}
	return &Postgres{pool: pool, writeLock: s.WriteLock}, nil
}

func (s Schema) prepare(ctx context.Context, pool *pgxpool.Pool, mode string) error {
	ms, err := s.migrations()
	if err != nil {
		return err
	}
	switch mode {
	case "", "auto":
		_, err = s.migrator(pool).Up(ctx, ms)
	case "check":
		err = s.migrator(pool).Check(ctx, ms)
	default:
		err = fmt.Errorf("%s: migrate mode must be auto or check, not %q", s.Service, mode)
	}
	return err
}

// Postgres is a Store in PostgreSQL.
type Postgres struct {
	pool      *pgxpool.Pool
	writeLock int64
}

func (p *Postgres) Close() { p.pool.Close() }

// Pool is for the tables a service keeps beside its documents.
func (p *Postgres) Pool() *pgxpool.Pool { return p.pool }

func (p *Postgres) Ping(ctx context.Context) error { return p.pool.Ping(ctx) }

func (p *Postgres) Read(ctx context.Context, fn func(Tx) error) error {
	return p.run(ctx, pgx.TxOptions{AccessMode: pgx.ReadOnly, IsoLevel: pgx.RepeatableRead}, false, fn)
}

func (p *Postgres) Write(ctx context.Context, fn func(Tx) error) error {
	return p.run(ctx, pgx.TxOptions{}, true, fn)
}

func (p *Postgres) run(ctx context.Context, opts pgx.TxOptions, write bool, fn func(Tx) error) error {
	t, err := p.pool.BeginTx(ctx, opts)
	if err != nil {
		return Error{err}
	}
	// Rolls back on an error and on a panic, which then goes on up; after a commit it does nothing.
	defer t.Rollback(context.Background())
	if write {
		if _, err := t.Exec(ctx, "SELECT pg_advisory_xact_lock($1)", p.writeLock); err != nil {
			return Error{err}
		}
	}
	if err := call(fn, &PostgresTx{Ctx: ctx, SQL: t}); err != nil {
		return err
	}
	if err := t.Commit(ctx); err != nil {
		return Error{err}
	}
	return nil
}

// PostgresTx is the Tx of a Postgres store. A service that keeps tables beside its documents uses SQL for them in the
// same transaction.
type PostgresTx struct {
	Ctx context.Context
	SQL pgx.Tx
}

func (t *PostgresTx) Get(k Kind, id string, out any) bool {
	var b []byte
	err := t.SQL.QueryRow(t.Ctx, "SELECT doc FROM "+k.Table+" WHERE id = $1", id).Scan(&b)
	if errors.Is(err, pgx.ErrNoRows) {
		return false
	}
	Fail(err)
	decode(b, out)
	return true
}

func (t *PostgresTx) List(k Kind, q Query, out any) {
	sql, args := listSQL(k, q)
	rows, err := t.SQL.Query(t.Ctx, sql, args...)
	Fail(err)
	docs, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (json.RawMessage, error) {
		var b []byte
		err := r.Scan(&b)
		return b, err
	})
	Fail(err)
	decodeList(docs, out)
}

func listSQL(k Kind, q Query) (string, []any) {
	var conds []string
	var args []any
	cond := func(expr string, v any) {
		args = append(args, v)
		conds = append(conds, fmt.Sprintf(expr, len(args)))
	}
	for _, c := range k.Cols {
		if v, ok := q.Where[c]; ok {
			cond(c+" = $%d", v)
		}
	}
	if k.Order != "" {
		if q.Before != "" {
			cond(k.Order+" < $%d", q.Before)
		}
		if q.From != "" {
			cond(k.Order+" >= $%d", q.From)
		}
		if q.To != "" {
			cond(k.Order+" < $%d", q.To)
		}
	}
	order := "id"
	if k.Order != "" {
		order = k.Order + " DESC, id"
	}
	if q.Due != nil {
		cond(q.Due.Col+" <> '' AND "+q.Due.Col+" <= $%d", q.Due.By)
		order = q.Due.Col + ", id"
		if k.Order != "" {
			order = q.Due.Col + ", " + k.Order + ", id"
		}
	}
	sql := "SELECT doc FROM " + k.Table
	if len(conds) > 0 {
		sql += " WHERE " + strings.Join(conds, " AND ")
	}
	sql += " ORDER BY " + order
	if q.Limit > 0 {
		args = append(args, q.Limit)
		sql += fmt.Sprintf(" LIMIT $%d", len(args))
	}
	return sql, args
}

func (t *PostgresTx) Put(k Kind, id string, v any) {
	b, err := json.Marshal(v)
	Fail(err)
	values := k.index(v)
	cols := []string{"id", "doc"}
	marks := []string{"$1", "$2"}
	sets := []string{"doc = EXCLUDED.doc", "updated_at = now()"}
	args := []any{id, b}
	for _, c := range k.Cols {
		args = append(args, values[c])
		cols = append(cols, c)
		marks = append(marks, fmt.Sprintf("$%d", len(args)))
		sets = append(sets, c+" = EXCLUDED."+c)
	}
	_, err = t.SQL.Exec(t.Ctx, fmt.Sprintf("INSERT INTO %s (%s) VALUES (%s) ON CONFLICT (id) DO UPDATE SET %s",
		k.Table, strings.Join(cols, ", "), strings.Join(marks, ", "), strings.Join(sets, ", ")), args...)
	Fail(frozen(err))
}

func (t *PostgresTx) Del(k Kind, ids ...string) {
	if len(ids) == 0 {
		return
	}
	_, err := t.SQL.Exec(t.Ctx, "DELETE FROM "+k.Table+" WHERE id = ANY($1)", ids)
	Fail(frozen(err))
}

// frozen turns the immutability triggers' refusal (SQLSTATE 55000) into ErrFrozen, as the memory store's.
func frozen(err error) error {
	var pe *pgconn.PgError
	if errors.As(err, &pe) && pe.Code == "55000" {
		return fmt.Errorf("%s: %w", pe.Message, ErrFrozen)
	}
	return err
}
