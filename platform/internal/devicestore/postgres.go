package devicestore

import (
	"context"
	"embed"
	"encoding/json"
	"errors"
	"fmt"
	"io"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/openkaldera/kaldera/contracts/go/wire"
	"github.com/openkaldera/kaldera/platform/internal/migrate"
)

//go:embed migrations/*.sql
var migrationFiles embed.FS

// lockKeyDevice is the advisory lock for the device service's migrations.
const lockKeyDevice = 0x63646e02 // "cdn" 02

// Migrations returns the embedded migrations, checked for layout and lint.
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

// Postgres is the replicated store.
type Postgres struct {
	db *pgxpool.Pool
}

// MigrateCommand runs "device migrate up|status|check" against dsn (the Kubernetes migration Job runs "up").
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
	return migrate.Command(ctx, &migrate.PG{Pool: pool, Table: "device_schema_migrations", LockKey: lockKeyDevice}, ms, action, out)
}

// OpenPostgres connects. mode is "auto" (apply pending migrations under the advisory lock) or "check" (refuse to
// start while migrations are pending), as for IAM.
func OpenPostgres(ctx context.Context, dsn, mode string) (*Postgres, error) {
	pool, err := pgxpool.New(ctx, dsn)
	if err != nil {
		return nil, err
	}
	ms, err := Migrations()
	if err != nil {
		pool.Close()
		return nil, err
	}
	m := &migrate.PG{Pool: pool, Table: "device_schema_migrations", LockKey: lockKeyDevice}
	switch mode {
	case "", "auto":
		_, err = m.Up(ctx, ms)
	case "check":
		err = m.Check(ctx, ms)
	default:
		err = fmt.Errorf("devicestore: migrate mode must be auto or check, not %q", mode)
	}
	if err != nil {
		pool.Close()
		return nil, err
	}
	return &Postgres{db: pool}, nil
}

func (p *Postgres) Desired(ctx context.Context, id string) (wire.DesiredState, bool, error) {
	var raw []byte
	var version int64
	err := p.db.QueryRow(ctx, `SELECT state, version FROM device_desired WHERE station_id = $1`, id).Scan(&raw, &version)
	if errors.Is(err, pgx.ErrNoRows) {
		return wire.DesiredState{}, false, nil
	}
	if err != nil {
		return wire.DesiredState{}, false, err
	}
	var ds wire.DesiredState
	if err := json.Unmarshal(raw, &ds); err != nil {
		return wire.DesiredState{}, false, err
	}
	ds.Version, ds.StationID = version, id
	return ds, true, nil
}

func (p *Postgres) AllDesired(ctx context.Context) (map[string]wire.DesiredState, error) {
	rows, err := p.db.Query(ctx, `SELECT station_id, state, version FROM device_desired`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]wire.DesiredState{}
	for rows.Next() {
		var id string
		var raw []byte
		var v int64
		if err := rows.Scan(&id, &raw, &v); err != nil {
			return nil, err
		}
		var ds wire.DesiredState
		if err := json.Unmarshal(raw, &ds); err != nil {
			return nil, err
		}
		ds.Version, ds.StationID = v, id
		out[id] = ds
	}
	return out, rows.Err()
}

// PutDesired assigns the next version in the same statement that stores the state, so concurrent replicas can
// never assign the same version.
func (p *Postgres) PutDesired(ctx context.Context, id string, ds wire.DesiredState) (wire.DesiredState, error) {
	ds.StationID = id
	ds.Version = 0
	raw, err := json.Marshal(ds)
	if err != nil {
		return wire.DesiredState{}, err
	}
	var v int64
	err = p.db.QueryRow(ctx, `INSERT INTO device_desired (station_id, version, state) VALUES ($1, 1, $2)
ON CONFLICT (station_id) DO UPDATE SET version = device_desired.version + 1, state = EXCLUDED.state, updated_at = now()
RETURNING version`, id, raw).Scan(&v)
	if err != nil {
		return wire.DesiredState{}, err
	}
	ds.Version = v
	return ds, nil
}

// PutAgent changes the agent key inside the stored state in the same statement that bumps the version, so a
// concurrent change to the rest of the desired state is not lost.
func (p *Postgres) PutAgent(ctx context.Context, id string, agent *wire.AgentRelease, def wire.DesiredState) (wire.DesiredState, error) {
	def.StationID, def.Version, def.Agent = id, 0, agent
	return p.putField(ctx, id, "agent", agent, agent == nil, def)
}

func (p *Postgres) PutLogs(ctx context.Context, id string, logs *wire.LogRequest, def wire.DesiredState) (wire.DesiredState, error) {
	def.StationID, def.Version, def.Logs = id, 0, logs
	return p.putField(ctx, id, "logs", logs, logs == nil, def)
}

func (p *Postgres) PutRemoteAccess(ctx context.Context, id string, ra *wire.RemoteAccessRequest, def wire.DesiredState) (wire.DesiredState, error) {
	def.StationID, def.Version, def.RemoteAccess = id, 0, ra
	return p.putField(ctx, id, "remote_access", ra, ra == nil, def)
}

func (p *Postgres) PutClips(ctx context.Context, id string, clips []wire.ClipRequest, def wire.DesiredState) (wire.DesiredState, error) {
	def.StationID, def.Version, def.Clips = id, 0, clips
	return p.putField(ctx, id, "clips", clips, len(clips) == 0, def)
}

// putField sets one top-level field of the stored state (removes it when clear), or stores def when there is none.
func (p *Postgres) putField(ctx context.Context, id, field string, value any, clear bool, def wire.DesiredState) (wire.DesiredState, error) {
	raw, err := json.Marshal(def)
	if err != nil {
		return wire.DesiredState{}, err
	}
	var fieldRaw []byte
	if !clear {
		if fieldRaw, err = json.Marshal(value); err != nil {
			return wire.DesiredState{}, err
		}
	}
	var v int64
	var state []byte
	err = p.db.QueryRow(ctx, `INSERT INTO device_desired (station_id, version, state) VALUES ($1, 1, $2)
ON CONFLICT (station_id) DO UPDATE SET version = device_desired.version + 1, updated_at = now(),
  state = CASE WHEN $3::jsonb IS NULL THEN device_desired.state - $4::text ELSE jsonb_set(device_desired.state, ARRAY[$4::text], $3::jsonb) END
RETURNING version, state`, id, raw, fieldRaw, field).Scan(&v, &state)
	if err != nil {
		return wire.DesiredState{}, err
	}
	var ds wire.DesiredState
	if err := json.Unmarshal(state, &ds); err != nil {
		return wire.DesiredState{}, err
	}
	ds.Version, ds.StationID = v, id
	return ds, nil
}

// PutProgram locks the station's row for the read-modify-write of its programs, so concurrent changes to other
// programs, the agent or the rest of the desired state are not lost.
func (p *Postgres) PutProgram(ctx context.Context, id, name string, spec *wire.ProgramSpec, def wire.DesiredState) (wire.DesiredState, error) {
	def.StationID, def.Version = id, 0
	raw, err := json.Marshal(def)
	if err != nil {
		return wire.DesiredState{}, err
	}
	tx, err := p.db.Begin(ctx)
	if err != nil {
		return wire.DesiredState{}, err
	}
	defer tx.Rollback(context.Background()) //nolint:errcheck // committed below, or nothing was written
	// Version 0 is never seen outside this transaction: the update below bumps it to 1.
	if _, err := tx.Exec(ctx, `INSERT INTO device_desired (station_id, version, state) VALUES ($1, 0, $2) ON CONFLICT (station_id) DO NOTHING`, id, raw); err != nil {
		return wire.DesiredState{}, err
	}
	var state []byte
	if err := tx.QueryRow(ctx, `SELECT state FROM device_desired WHERE station_id = $1 FOR UPDATE`, id).Scan(&state); err != nil {
		return wire.DesiredState{}, err
	}
	var ds wire.DesiredState
	if err := json.Unmarshal(state, &ds); err != nil {
		return wire.DesiredState{}, err
	}
	ds.Programs = withProgram(ds.Programs, name, spec)
	ds.StationID, ds.Version = id, 0
	if raw, err = json.Marshal(ds); err != nil {
		return wire.DesiredState{}, err
	}
	if err := tx.QueryRow(ctx, `UPDATE device_desired SET version = version + 1, state = $2, updated_at = now() WHERE station_id = $1 RETURNING version`,
		id, raw).Scan(&ds.Version); err != nil {
		return wire.DesiredState{}, err
	}
	return ds, tx.Commit(ctx)
}

func (p *Postgres) PutHeartbeat(ctx context.Context, id string, hb Heartbeat) error {
	comps, err := json.Marshal(hb.Components)
	if err != nil {
		return err
	}
	if hb.Components == nil {
		comps = []byte("[]")
	}
	var update []byte
	if hb.Update != nil {
		if update, err = json.Marshal(hb.Update); err != nil {
			return err
		}
	}
	progs := []byte("[]")
	if hb.Programs != nil {
		if progs, err = json.Marshal(hb.Programs); err != nil {
			return err
		}
	}
	var remote []byte
	if hb.RemoteAccess != nil {
		if remote, err = json.Marshal(hb.RemoteAccess); err != nil {
			return err
		}
	}
	recs, err := jsonArray(hb.Recordings)
	if err != nil {
		return err
	}
	clips, err := jsonArray(hb.Clips)
	if err != nil {
		return err
	}
	_, err = p.db.Exec(ctx, `INSERT INTO device_heartbeats (station_id, last_seen, pending_bytes, agent_version, components, platform, flavor, update_status, programs, remote_access, recordings, clips)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
ON CONFLICT (station_id) DO UPDATE SET last_seen = EXCLUDED.last_seen, pending_bytes = EXCLUDED.pending_bytes,
  agent_version = EXCLUDED.agent_version, components = EXCLUDED.components, platform = EXCLUDED.platform, flavor = EXCLUDED.flavor,
  update_status = EXCLUDED.update_status, programs = EXCLUDED.programs, remote_access = EXCLUDED.remote_access,
  recordings = EXCLUDED.recordings, clips = EXCLUDED.clips
  WHERE device_heartbeats.last_seen <= EXCLUDED.last_seen`,
		id, hb.LastSeen, hb.PendingBytes, hb.AgentVersion, comps, hb.Platform, hb.Flavor, update, progs, remote, recs, clips)
	return err
}

func jsonArray[T any](v []T) ([]byte, error) {
	if v == nil {
		return []byte("[]"), nil
	}
	return json.Marshal(v)
}

func (p *Postgres) Heartbeats(ctx context.Context) (map[string]Heartbeat, error) {
	rows, err := p.db.Query(ctx, `SELECT station_id, last_seen, pending_bytes, agent_version, components, platform, flavor, update_status, programs, remote_access, recordings, clips FROM device_heartbeats`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]Heartbeat{}
	for rows.Next() {
		var id string
		var hb Heartbeat
		var comps, update, progs, remote, recs, clips []byte
		if err := rows.Scan(&id, &hb.LastSeen, &hb.PendingBytes, &hb.AgentVersion, &comps, &hb.Platform, &hb.Flavor, &update, &progs, &remote, &recs, &clips); err != nil {
			return nil, err
		}
		if err := json.Unmarshal(recs, &hb.Recordings); err != nil {
			return nil, err
		}
		if err := json.Unmarshal(clips, &hb.Clips); err != nil {
			return nil, err
		}
		if len(hb.Recordings) == 0 {
			hb.Recordings = nil
		}
		if len(hb.Clips) == 0 {
			hb.Clips = nil
		}
		if err := json.Unmarshal(progs, &hb.Programs); err != nil {
			return nil, err
		}
		if len(hb.Programs) == 0 {
			hb.Programs = nil
		}
		if err := json.Unmarshal(comps, &hb.Components); err != nil {
			return nil, err
		}
		if update != nil {
			if err := json.Unmarshal(update, &hb.Update); err != nil {
				return nil, err
			}
		}
		if remote != nil {
			if err := json.Unmarshal(remote, &hb.RemoteAccess); err != nil {
				return nil, err
			}
		}
		hb.LastSeen = hb.LastSeen.UTC()
		out[id] = hb
	}
	return out, rows.Err()
}

func (p *Postgres) PutGateway(ctx context.Context, g Gateway) error {
	_, err := p.db.Exec(ctx, `INSERT INTO device_gateways (gateway_id, received_at, status) VALUES ($1, $2, $3)
ON CONFLICT (gateway_id) DO UPDATE SET received_at = EXCLUDED.received_at, status = EXCLUDED.status
WHERE device_gateways.received_at <= EXCLUDED.received_at`, g.ID, g.ReceivedAt, []byte(g.Status))
	return err
}

func (p *Postgres) Gateways(ctx context.Context) ([]Gateway, error) {
	rows, err := p.db.Query(ctx, `SELECT gateway_id, received_at, status FROM device_gateways ORDER BY gateway_id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Gateway
	for rows.Next() {
		var g Gateway
		var raw []byte
		if err := rows.Scan(&g.ID, &g.ReceivedAt, &raw); err != nil {
			return nil, err
		}
		g.ReceivedAt, g.Status = g.ReceivedAt.UTC(), json.RawMessage(raw)
		out = append(out, g)
	}
	return out, rows.Err()
}

func (p *Postgres) Ping(ctx context.Context) error { return p.db.Ping(ctx) }
func (p *Postgres) Close()                         { p.db.Close() }
