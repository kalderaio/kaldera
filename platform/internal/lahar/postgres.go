package lahar

import (
	"context"
	"embed"
	"io"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/docstore"
)

//go:embed migrations/*.sql
var migrationFiles embed.FS

var schema = docstore.Schema{Service: "lahar", Files: migrationFiles, MigrateLock: 0x63646e50, WriteLock: 0x63646e51}

func MigrateCommand(ctx context.Context, dsn, action string, out io.Writer) int {
	return schema.MigrateCommand(ctx, dsn, action, out)
}

// PGStore keeps the documents and the readings in PostgreSQL.
type PGStore struct{ *docstore.Postgres }

func OpenPG(ctx context.Context, dsn, mode string) (*PGStore, error) {
	docs, err := schema.Open(ctx, dsn, mode)
	if err != nil {
		return nil, err
	}
	return &PGStore{docs}, nil
}

func (p *PGStore) Read(ctx context.Context, fn func(tx) error) error {
	return p.Postgres.Read(ctx, withReadings(fn))
}

func (p *PGStore) Write(ctx context.Context, fn func(tx) error) error {
	return p.Postgres.Write(ctx, withReadings(fn))
}

func withReadings(fn func(tx) error) func(docstore.Tx) error {
	return func(t docstore.Tx) error { return fn(&pgTx{t.(*docstore.PostgresTx)}) }
}

type pgTx struct{ *docstore.PostgresTx }

func (t *pgTx) addReadings(source string, rs []reading) {
	for i := 0; i < len(rs); i += 5000 {
		chunk := rs[i:min(len(rs), i+5000)]
		ats := make([]time.Time, len(chunk))
		vals := make([]float64, len(chunk))
		for j, r := range chunk {
			ats[j], vals[j] = r.At.UTC(), r.Value
		}
		_, err := t.SQL.Exec(t.Ctx, `INSERT INTO lahar_readings (source, at, value)
			SELECT $1, a, v FROM unnest($2::timestamptz[], $3::float8[]) AS x(a, v)
			ON CONFLICT (source, at) DO UPDATE SET value = EXCLUDED.value`, source, ats, vals)
		docstore.Fail(err)
	}
}

func (t *pgTx) bucketed(source string, from, to time.Time, step time.Duration, useMax bool) map[int64]float64 {
	agg := "sum(value)"
	if useMax {
		agg = "max(value)"
	}
	rows, err := t.SQL.Query(t.Ctx, `SELECT (floor(extract(epoch FROM at) / $4) * $4)::bigint AS b, `+agg+`
		FROM lahar_readings WHERE source = $1 AND at >= $2 AND at < $3 GROUP BY b`, source, from, to, int64(step.Seconds()))
	docstore.Fail(err)
	defer rows.Close()
	out := map[int64]float64{}
	for rows.Next() {
		var b int64
		var v float64
		if err := rows.Scan(&b, &v); err != nil {
			docstore.Fail(err)
		}
		out[b] = v
	}
	if err := rows.Err(); err != nil {
		docstore.Fail(err)
	}
	return out
}

func (t *pgTx) dropReadings(source string) {
	if _, err := t.SQL.Exec(t.Ctx, "DELETE FROM lahar_readings WHERE source = $1", source); err != nil {
		docstore.Fail(err)
	}
}

func (t *pgTx) hasReadings(source string) bool {
	var ok bool
	if err := t.SQL.QueryRow(t.Ctx, "SELECT EXISTS (SELECT 1 FROM lahar_readings WHERE source = $1)", source).Scan(&ok); err != nil {
		docstore.Fail(err)
	}
	return ok
}
