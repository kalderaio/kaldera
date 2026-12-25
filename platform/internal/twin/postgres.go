package twin

import (
	"context"
	"embed"
	"encoding/json"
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
	lockKeyMigrate    = 0x74776e30 // migrations
	lockKeyPrediction = 0x74776e31 // changes to predictions, among the replicas
	migrationTable    = "twin_schema_migrations"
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
			err = fmt.Errorf("twin: migrate mode must be auto or check, not %q", mode)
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

func (p *PGStore) Current(ctx context.Context) (map[string]NodeState, error) {
	rows, err := p.db.Query(ctx, "SELECT state FROM twin_current")
	if err != nil {
		return nil, err
	}
	out := map[string]NodeState{}
	for _, s := range collectJSON[NodeState](rows, &err) {
		out[s.ID] = s
	}
	return out, err
}

func (p *PGStore) Record(ctx context.Context, at time.Time, changed []NodeState, removed []string) error {
	return pgx.BeginFunc(ctx, p.db, func(tx pgx.Tx) error {
		for _, s := range changed {
			b, _ := json.Marshal(s)
			if _, err := tx.Exec(ctx, "INSERT INTO twin_state_changes (at, node_id, state) VALUES ($1, $2, $3)", at, s.ID, b); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx, "INSERT INTO twin_current (node_id, state) VALUES ($1, $2) ON CONFLICT (node_id) DO UPDATE SET state = EXCLUDED.state", s.ID, b); err != nil {
				return err
			}
		}
		if len(removed) > 0 {
			if _, err := tx.Exec(ctx, "DELETE FROM twin_current WHERE node_id = ANY($1)", removed); err != nil {
				return err
			}
		}
		return nil
	})
}

func (p *PGStore) HasSnapshot(ctx context.Context, day time.Time) (bool, error) {
	var n int
	err := p.db.QueryRow(ctx, "SELECT count(*) FROM twin_snapshots WHERE day = $1", day).Scan(&n)
	return n > 0, err
}

func (p *PGStore) PutSnapshot(ctx context.Context, day, at time.Time, states []NodeState) error {
	return pgx.BeginFunc(ctx, p.db, func(tx pgx.Tx) error {
		for _, s := range states {
			b, _ := json.Marshal(s)
			if _, err := tx.Exec(ctx, "INSERT INTO twin_snapshots (day, node_id, at, state) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING", day, s.ID, at, b); err != nil {
				return err
			}
		}
		return nil
	})
}

func (p *PGStore) SnapshotBefore(ctx context.Context, t time.Time) (time.Time, []NodeState, bool, error) {
	var day time.Time
	var at time.Time
	err := p.db.QueryRow(ctx, "SELECT day, max(at) FROM twin_snapshots WHERE at <= $1 GROUP BY day ORDER BY day DESC LIMIT 1", t).Scan(&day, &at)
	if err == pgx.ErrNoRows {
		return time.Time{}, nil, false, nil
	}
	if err != nil {
		return time.Time{}, nil, false, err
	}
	rows, err := p.db.Query(ctx, "SELECT state FROM twin_snapshots WHERE day = $1 ORDER BY node_id", day)
	if err != nil {
		return time.Time{}, nil, false, err
	}
	states := collectJSON[NodeState](rows, &err)
	return at, states, true, err
}

func (p *PGStore) StateChanges(ctx context.Context, from, to time.Time) ([]StateChange, error) {
	rows, err := p.db.Query(ctx, "SELECT at, state FROM twin_state_changes WHERE at > $1 AND at <= $2 ORDER BY at, id", from, to)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []StateChange
	for rows.Next() {
		var c StateChange
		var b []byte
		if err := rows.Scan(&c.At, &b); err != nil {
			return nil, err
		}
		if err := json.Unmarshal(b, &c.State); err != nil {
			return nil, err
		}
		out = append(out, c)
	}
	return out, rows.Err()
}

const rankSQL = "CASE %s WHEN 'x' THEN 3 WHEN 'd' THEN 2 WHEN 'u' THEN 1 WHEN 'p' THEN 1 ELSE 0 END"

func (p *PGStore) PutHours(ctx context.Context, hour time.Time, conds map[string]byte) error {
	b := &pgx.Batch{}
	sql := "INSERT INTO twin_hours (hour, node_id, cond) VALUES ($1, $2, $3) ON CONFLICT (hour, node_id) DO UPDATE SET cond = EXCLUDED.cond WHERE " +
		fmt.Sprintf(rankSQL, "EXCLUDED.cond") + " > " + fmt.Sprintf(rankSQL, "twin_hours.cond")
	for id, c := range conds {
		b.Queue(sql, hour, id, string(c))
	}
	return p.db.SendBatch(ctx, b).Close()
}

func (p *PGStore) Hours(ctx context.Context, from, to time.Time) (map[string]map[time.Time]byte, error) {
	rows, err := p.db.Query(ctx, "SELECT hour, node_id, cond FROM twin_hours WHERE hour >= $1 AND hour <= $2", from, to)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]map[time.Time]byte{}
	for rows.Next() {
		var h time.Time
		var id, c string
		if err := rows.Scan(&h, &id, &c); err != nil {
			return nil, err
		}
		if out[id] == nil {
			out[id] = map[time.Time]byte{}
		}
		if c != "" {
			out[id][h.UTC()] = c[0]
		}
	}
	return out, rows.Err()
}

func (p *PGStore) PutChanges(ctx context.Context, cs []Change) error {
	if len(cs) == 0 {
		return nil
	}
	b := &pgx.Batch{}
	for _, c := range cs {
		doc, _ := json.Marshal(c)
		b.Queue("INSERT INTO twin_changes (id, at, doc) VALUES ($1, $2, $3) ON CONFLICT (id) DO UPDATE SET at = EXCLUDED.at, doc = EXCLUDED.doc", c.ID, c.At, doc)
	}
	return p.db.SendBatch(ctx, b).Close()
}

func (p *PGStore) Changes(ctx context.Context, from, to time.Time) ([]Change, error) {
	rows, err := p.db.Query(ctx, "SELECT doc FROM twin_changes WHERE at >= $1 AND at <= $2", from, to)
	if err != nil {
		return nil, err
	}
	out := collectJSON[Change](rows, &err)
	return out, err
}

func (p *PGStore) PutSamples(ctx context.Context, ss []MetricSample) error {
	if len(ss) == 0 {
		return nil
	}
	b := &pgx.Batch{}
	for _, s := range ss {
		b.Queue("INSERT INTO twin_samples (node_id, metric, hour, v) VALUES ($1, $2, $3, $4) ON CONFLICT (metric, node_id, hour) DO UPDATE SET v = GREATEST(twin_samples.v, EXCLUDED.v)",
			s.NodeID, s.Metric, s.Hour, s.V)
	}
	return p.db.SendBatch(ctx, b).Close()
}

func (p *PGStore) Samples(ctx context.Context, metric string, from time.Time) ([]MetricSample, error) {
	rows, err := p.db.Query(ctx, "SELECT node_id, hour, v FROM twin_samples WHERE metric = $1 AND hour >= $2 ORDER BY hour", metric, from)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []MetricSample
	for rows.Next() {
		s := MetricSample{Metric: metric}
		if err := rows.Scan(&s.NodeID, &s.Hour, &s.V); err != nil {
			return nil, err
		}
		s.Hour = s.Hour.UTC()
		out = append(out, s)
	}
	return out, rows.Err()
}

func (p *PGStore) Prune(ctx context.Context, before time.Time) error {
	for _, q := range []string{
		"DELETE FROM twin_state_changes WHERE at < $1",
		"DELETE FROM twin_snapshots WHERE at < $1",
		"DELETE FROM twin_hours WHERE hour < $1",
		"DELETE FROM twin_changes WHERE at < $1",
		"DELETE FROM twin_samples WHERE hour < $1",
	} {
		if _, err := p.db.Exec(ctx, q, before); err != nil {
			return err
		}
	}
	return nil
}

func (p *PGStore) Meta(ctx context.Context, key string) (string, error) {
	var v string
	err := p.db.QueryRow(ctx, "SELECT value FROM twin_meta WHERE key = $1", key).Scan(&v)
	if err == pgx.ErrNoRows {
		return "", nil
	}
	return v, err
}

func (p *PGStore) PutMeta(ctx context.Context, key, value string) error {
	_, err := p.db.Exec(ctx, "INSERT INTO twin_meta (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", key, value)
	return err
}

func (p *PGStore) PutForecasts(ctx context.Context, fs []Forecast) error {
	return pgx.BeginFunc(ctx, p.db, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, "DELETE FROM twin_forecasts"); err != nil {
			return err
		}
		for _, f := range fs {
			b, _ := json.Marshal(f)
			if _, err := tx.Exec(ctx, "INSERT INTO twin_forecasts (id, doc) VALUES ($1, $2)", f.ID, b); err != nil {
				return err
			}
		}
		return nil
	})
}

func (p *PGStore) Forecasts(ctx context.Context) ([]Forecast, error) {
	rows, err := p.db.Query(ctx, "SELECT doc FROM twin_forecasts ORDER BY id")
	if err != nil {
		return nil, err
	}
	out := collectJSON[Forecast](rows, &err)
	return out, err
}

func (p *PGStore) Predictions(ctx context.Context) ([]Prediction, error) {
	rows, err := p.db.Query(ctx, "SELECT doc FROM twin_predictions")
	if err != nil {
		return nil, err
	}
	out := collectJSON[Prediction](rows, &err)
	return out, err
}

func (p *PGStore) PutPrediction(ctx context.Context, pr Prediction) error {
	b, _ := json.Marshal(pr)
	_, err := p.db.Exec(ctx, "INSERT INTO twin_predictions (id, doc) VALUES ($1, $2) ON CONFLICT (id) DO UPDATE SET doc = EXCLUDED.doc, updated_at = now()", pr.ID, b)
	return err
}

func (p *PGStore) UpdatePrediction(ctx context.Context, id string, fn func(p *Prediction) error) (Prediction, error) {
	var out Prediction
	err := pgx.BeginFunc(ctx, p.db, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, "SELECT pg_advisory_xact_lock($1)", lockKeyPrediction); err != nil {
			return err
		}
		var b []byte
		err := tx.QueryRow(ctx, "SELECT doc FROM twin_predictions WHERE id = $1", id).Scan(&b)
		if err == pgx.ErrNoRows {
			return errNotFound
		}
		if err != nil {
			return err
		}
		if err := json.Unmarshal(b, &out); err != nil {
			return err
		}
		if err := fn(&out); err != nil {
			return err
		}
		nb, _ := json.Marshal(out)
		_, err = tx.Exec(ctx, "UPDATE twin_predictions SET doc = $2, updated_at = now() WHERE id = $1", id, nb)
		return err
	})
	return out, err
}

func (p *PGStore) Scenarios(ctx context.Context) ([]Scenario, error) {
	rows, err := p.db.Query(ctx, "SELECT doc FROM twin_scenarios")
	if err != nil {
		return nil, err
	}
	out := collectJSON[Scenario](rows, &err)
	return out, err
}

func (p *PGStore) Scenario(ctx context.Context, id string) (Scenario, bool, error) {
	var b []byte
	err := p.db.QueryRow(ctx, "SELECT doc FROM twin_scenarios WHERE id = $1", id).Scan(&b)
	if err == pgx.ErrNoRows {
		return Scenario{}, false, nil
	}
	if err != nil {
		return Scenario{}, false, err
	}
	var s Scenario
	return s, true, json.Unmarshal(b, &s)
}

func (p *PGStore) PutScenario(ctx context.Context, s Scenario) error {
	b, _ := json.Marshal(s)
	_, err := p.db.Exec(ctx, "INSERT INTO twin_scenarios (id, doc) VALUES ($1, $2) ON CONFLICT (id) DO UPDATE SET doc = EXCLUDED.doc, updated_at = now()", s.ID, b)
	return err
}

func (p *PGStore) DeleteScenario(ctx context.Context, id string) (bool, error) {
	tag, err := p.db.Exec(ctx, "DELETE FROM twin_scenarios WHERE id = $1", id)
	return tag.RowsAffected() > 0, err
}

func (p *PGStore) ForwardRuns(ctx context.Context, volcano string) ([]ForwardRun, error) {
	rows, err := p.db.Query(ctx, "SELECT doc FROM twin_forward_runs WHERE volcano = $1", volcano)
	if err != nil {
		return nil, err
	}
	out := collectJSON[ForwardRun](rows, &err)
	return out, err
}

func (p *PGStore) ForwardRun(ctx context.Context, id string) (ForwardRun, bool, error) {
	var b []byte
	err := p.db.QueryRow(ctx, "SELECT doc FROM twin_forward_runs WHERE id = $1", id).Scan(&b)
	if err == pgx.ErrNoRows {
		return ForwardRun{}, false, nil
	}
	if err != nil {
		return ForwardRun{}, false, err
	}
	var r ForwardRun
	return r, true, json.Unmarshal(b, &r)
}

func (p *PGStore) PutForwardRun(ctx context.Context, r ForwardRun) error {
	b, _ := json.Marshal(r)
	_, err := p.db.Exec(ctx, `INSERT INTO twin_forward_runs (id, volcano, doc) VALUES ($1, $2, $3)
		ON CONFLICT (id) DO UPDATE SET doc = EXCLUDED.doc, updated_at = now()`, r.ID, r.Volcano, b)
	return err
}

func (p *PGStore) DeleteForwardRun(ctx context.Context, id string) (bool, error) {
	tag, err := p.db.Exec(ctx, "DELETE FROM twin_forward_runs WHERE id = $1", id)
	return tag.RowsAffected() > 0, err
}

// collectJSON decodes a single JSONB column from every row; the first error is kept in *errp.
func collectJSON[T any](rows pgx.Rows, errp *error) []T {
	defer rows.Close()
	var out []T
	for rows.Next() {
		var b []byte
		if err := rows.Scan(&b); err != nil {
			*errp = err
			return nil
		}
		var v T
		if err := json.Unmarshal(b, &v); err != nil {
			*errp = err
			return nil
		}
		out = append(out, v)
	}
	if err := rows.Err(); err != nil {
		*errp = err
	}
	return out
}
