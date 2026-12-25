package registry

import (
	"context"
	"encoding/json"
	"fmt"
	"math/rand/v2"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/openkaldera/kaldera/contracts/go/wire"
)

func ev(seq int, typ, id, kind string, obj any) CloudEvent {
	b, _ := json.Marshal(obj)
	return CloudEvent{ID: fmt.Sprintf("evt-%d", seq), Sequence: seq, Time: time.Date(2026, 11, 28, 0, seq, 0, 0, time.UTC),
		Data: EventData{Event: wire.ObjectEvent{ObjectType: typ, ObjectID: id, Kind: kind}, Object: b}}
}

func replicaContract(t *testing.T, rs ReplicaStore) {
	t.Helper()
	ctx := context.Background()
	site := func(name string) map[string]string { return map[string]string{"id": "site-a", "display_name": name} }
	// Out of order and duplicated: the newest sequence wins.
	if err := rs.Apply(ctx, "id-obs1", []CloudEvent{ev(1, "site", "site-a", "created", site("A1")), ev(3, "site", "site-a", "updated", site("A3"))}, 2); err != nil {
		t.Fatal(err)
	}
	if err := rs.Apply(ctx, "id-obs1", []CloudEvent{ev(2, "site", "site-a", "updated", site("A2")), ev(3, "site", "site-a", "updated", site("A3"))}, 4); err != nil {
		t.Fatal(err)
	}
	if err := rs.Apply(ctx, "id-obs1", []CloudEvent{ev(4, "asset", "ast-1", "created", map[string]string{"id": "ast-1"}),
		ev(5, "asset", "ast-1", "removed", nil)}, 6); err != nil {
		t.Fatal(err)
	}
	if err := rs.Apply(ctx, "id-obs2", []CloudEvent{ev(1, "site", "site-a", "created", site("other region"))}, 1); err != nil {
		t.Fatal(err)
	}
	objs, err := rs.Objects(ctx, "id-obs1", "")
	if err != nil {
		t.Fatal(err)
	}
	if len(objs) != 1 || objs[0].Sequence != 3 {
		t.Fatalf("objects: %+v", objs)
	}
	var s struct {
		Name string `json:"display_name"`
	}
	json.Unmarshal(objs[0].Object, &s)
	if s.Name != "A3" {
		t.Fatalf("replayed older state won: %s", s.Name)
	}
	regions, err := rs.Regions(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if len(regions) != 2 || regions[0].Region != "id-obs1" || regions[0].Sequence != 5 || regions[0].Offset != 6 || regions[0].Objects != 1 {
		t.Fatalf("regions: %+v", regions)
	}
	if o, _ := rs.Objects(ctx, "id-obs2", "site"); len(o) != 1 {
		t.Fatalf("regions are kept apart: %+v", o)
	}
}

func TestReplicaFile(t *testing.T) {
	replicaContract(t, &FileReplicas{Path: filepath.Join(t.TempDir(), "replicas.json")})
}

func TestReplicaPostgres(t *testing.T) {
	url := os.Getenv("TEST_POSTGRES_URL")
	if url == "" {
		t.Skip("TEST_POSTGRES_URL not set")
	}
	ctx := context.Background()
	schema := fmt.Sprintf("reptest_%d", rand.Uint32())
	admin, err := pgxpool.New(ctx, url)
	if err != nil {
		t.Fatal(err)
	}
	defer admin.Close()
	admin.Exec(ctx, "CREATE SCHEMA "+schema)
	defer admin.Exec(context.Background(), "DROP SCHEMA "+schema+" CASCADE")
	p, err := OpenPG(ctx, url+"&search_path="+schema, "auto")
	if err != nil {
		t.Fatal(err)
	}
	defer p.Close()
	replicaContract(t, p)
}

func TestRegionOfTopic(t *testing.T) {
	for topic, want := range map[string]string{"id-obs1.resource.events.registry": "id-obs1", "resource.events.registry": "",
		"a.b.resource.events.registry": "", "id-obs1.waveform.mseed.v1": ""} {
		if got := RegionOfTopic(topic); got != want {
			t.Errorf("%s: %q, want %q", topic, got, want)
		}
	}
}
