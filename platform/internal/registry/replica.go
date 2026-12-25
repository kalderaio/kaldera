package registry

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/openkaldera/kaldera/shared/durable"
)

// Replicas follow other regions' registries from their change events. Each region's objects are a
// read-only copy: only the home region accepts writes. An event is applied when its change-log sequence
// is newer than the copy's, so replays and duplicates change nothing, and the copy converges whatever the order.

// ReplicaObject is one object as its home region last described it.
type ReplicaObject struct {
	Region   string          `json:"region"`
	Type     string          `json:"type"`
	ID       string          `json:"id"`
	Sequence int             `json:"sequence"`
	EventID  string          `json:"event_id"`
	At       time.Time       `json:"at"`
	Deleted  bool            `json:"deleted,omitempty"`
	Object   json.RawMessage `json:"object,omitempty"`
}

// RegionState is how far a region's copy has come.
type RegionState struct {
	Region    string    `json:"region"`
	Sequence  int       `json:"sequence"`     // newest change-log position applied
	EventAt   time.Time `json:"event_at"`     // when that change was made in the region
	AppliedAt time.Time `json:"applied_at"`   // when it was applied here
	Offset    int64     `json:"kafka_offset"` // next offset to read on the mirrored topic
	Objects   int       `json:"objects"`
}

type ReplicaStore interface {
	// Apply applies events of one region in order and records the Kafka offset after them, atomically.
	Apply(ctx context.Context, region string, evs []CloudEvent, nextOffset int64) error
	Regions(ctx context.Context) ([]RegionState, error)
	Objects(ctx context.Context, region, typ string) ([]ReplicaObject, error)
}

func replicaKey(typ, id string) string { return typ + "/" + id }

func toObject(region string, e CloudEvent) ReplicaObject {
	o := ReplicaObject{Region: region, Type: e.Data.Event.ObjectType, ID: e.Data.Event.ObjectID, Sequence: e.Sequence,
		EventID: e.ID, At: e.Time}
	if len(e.Data.Object) == 0 || string(e.Data.Object) == "null" {
		o.Deleted = true
	} else {
		o.Object = e.Data.Object
	}
	return o
}

// --- file (development) ---------------------------------------------------------------------------------

// FileReplicas keeps every region's copy in one JSON file.
type FileReplicas struct {
	Path string
	mu   sync.Mutex
	st   *fileReplicaState
}

type fileReplicaState struct {
	Regions map[string]*RegionState             `json:"regions"`
	Objects map[string]map[string]ReplicaObject `json:"objects"` // region -> key -> object
}

func (f *FileReplicas) load() error {
	if f.st != nil {
		return nil
	}
	f.st = &fileReplicaState{Regions: map[string]*RegionState{}, Objects: map[string]map[string]ReplicaObject{}}
	if err := durable.ReadJSON(f.Path, f.st); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	return nil
}

func (f *FileReplicas) Apply(_ context.Context, region string, evs []CloudEvent, next int64) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if err := f.load(); err != nil {
		return err
	}
	rs := f.st.Regions[region]
	if rs == nil {
		rs = &RegionState{Region: region}
		f.st.Regions[region] = rs
		f.st.Objects[region] = map[string]ReplicaObject{}
	}
	for _, e := range evs {
		o := toObject(region, e)
		k := replicaKey(o.Type, o.ID)
		if cur, ok := f.st.Objects[region][k]; ok && cur.Sequence >= o.Sequence {
			continue
		}
		f.st.Objects[region][k] = o
		if e.Sequence > rs.Sequence {
			rs.Sequence, rs.EventAt = e.Sequence, e.Time
		}
	}
	rs.Offset, rs.AppliedAt = next, time.Now().UTC()
	return durable.WriteJSON(f.Path, f.st)
}

func (f *FileReplicas) Regions(context.Context) ([]RegionState, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if err := f.load(); err != nil {
		return nil, err
	}
	var out []RegionState
	for r, rs := range f.st.Regions {
		c := *rs
		for _, o := range f.st.Objects[r] {
			if !o.Deleted {
				c.Objects++
			}
		}
		out = append(out, c)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Region < out[j].Region })
	return out, nil
}

func (f *FileReplicas) Objects(_ context.Context, region, typ string) ([]ReplicaObject, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if err := f.load(); err != nil {
		return nil, err
	}
	var out []ReplicaObject
	for _, o := range f.st.Objects[region] {
		if !o.Deleted && (typ == "" || o.Type == typ) {
			out = append(out, o)
		}
	}
	sort.Slice(out, func(i, j int) bool { return replicaKey(out[i].Type, out[i].ID) < replicaKey(out[j].Type, out[j].ID) })
	return out, nil
}

// --- PostgreSQL -----------------------------------------------------------------------------------------

func (p *PGBackend) Apply(ctx context.Context, region string, evs []CloudEvent, next int64) error {
	return pgx.BeginFunc(ctx, p.db, func(tx pgx.Tx) error {
		var maxSeq int
		var maxAt time.Time
		for _, e := range evs {
			o := toObject(region, e)
			if _, err := tx.Exec(ctx, `INSERT INTO registry_replica (region, type, id, sequence, event_id, at, deleted, object)
				VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
				ON CONFLICT (region, type, id) DO UPDATE SET sequence = EXCLUDED.sequence, event_id = EXCLUDED.event_id,
				  at = EXCLUDED.at, deleted = EXCLUDED.deleted, object = EXCLUDED.object
				WHERE registry_replica.sequence < EXCLUDED.sequence`,
				region, o.Type, o.ID, o.Sequence, o.EventID, o.At, o.Deleted, nullJSON(o.Object)); err != nil {
				return err
			}
			if e.Sequence > maxSeq {
				maxSeq, maxAt = e.Sequence, e.Time
			}
		}
		_, err := tx.Exec(ctx, `INSERT INTO registry_replica_regions (region, sequence, event_at, applied_at, kafka_offset)
			VALUES ($1, $2, $3, now(), $4)
			ON CONFLICT (region) DO UPDATE SET
			  sequence = GREATEST(registry_replica_regions.sequence, EXCLUDED.sequence),
			  event_at = CASE WHEN EXCLUDED.sequence > registry_replica_regions.sequence THEN EXCLUDED.event_at
			                  ELSE registry_replica_regions.event_at END,
			  applied_at = now(), kafka_offset = EXCLUDED.kafka_offset`, region, maxSeq, nullTime(maxAt), next)
		return err
	})
}

func nullJSON(b json.RawMessage) any {
	if len(b) == 0 {
		return nil
	}
	return []byte(b)
}

func nullTime(t time.Time) any {
	if t.IsZero() {
		return nil
	}
	return t
}

func (p *PGBackend) Regions(ctx context.Context) ([]RegionState, error) {
	rows, err := p.db.Query(ctx, `SELECT r.region, r.sequence, COALESCE(r.event_at, 'epoch'), r.applied_at, r.kafka_offset,
		(SELECT count(*) FROM registry_replica o WHERE o.region = r.region AND NOT o.deleted)
		FROM registry_replica_regions r ORDER BY r.region`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []RegionState
	for rows.Next() {
		var rs RegionState
		if err := rows.Scan(&rs.Region, &rs.Sequence, &rs.EventAt, &rs.AppliedAt, &rs.Offset, &rs.Objects); err != nil {
			return nil, err
		}
		out = append(out, rs)
	}
	return out, rows.Err()
}

func (p *PGBackend) Objects(ctx context.Context, region, typ string) ([]ReplicaObject, error) {
	rows, err := p.db.Query(ctx, `SELECT region, type, id, sequence, event_id, at, object FROM registry_replica
		WHERE region = $1 AND ($2 = '' OR type = $2) AND NOT deleted ORDER BY type, id`, region, typ)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []ReplicaObject
	for rows.Next() {
		var o ReplicaObject
		var obj []byte
		if err := rows.Scan(&o.Region, &o.Type, &o.ID, &o.Sequence, &o.EventID, &o.At, &obj); err != nil {
			return nil, err
		}
		o.Object = obj
		out = append(out, o)
	}
	return out, rows.Err()
}

// ReplicaTopicSuffix is how MirrorMaker 2 names a region's mirrored events: "<region>.resource.events.registry".
const ReplicaTopicSuffix = ".resource.events.registry"

// RegionOfTopic returns the region of a mirrored topic, or "" for any other topic.
func RegionOfTopic(topic string) string {
	r, ok := strings.CutSuffix(topic, ReplicaTopicSuffix)
	if !ok || r == "" || strings.Contains(r, ".") {
		return ""
	}
	return r
}
