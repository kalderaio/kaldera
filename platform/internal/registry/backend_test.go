package registry

import (
	"context"
	"fmt"
	"math/rand/v2"
	"os"
	"sync"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/openkaldera/kaldera/contracts/go/wire"
)

func TestMigrationsLint(t *testing.T) {
	if _, err := Migrations(); err != nil {
		t.Fatal(err)
	}
}

// Two replicas on one database: concurrent writes through both are all kept, each replica sees the other's
// changes on its next read, and the change log stays one unbroken chain.
func TestPostgresReplicas(t *testing.T) {
	url := os.Getenv("TEST_POSTGRES_URL")
	if url == "" {
		t.Skip("TEST_POSTGRES_URL not set")
	}
	ctx := context.Background()
	schema := fmt.Sprintf("regtest_%d", rand.Uint32())
	admin, err := pgxpool.New(ctx, url)
	if err != nil {
		t.Fatal(err)
	}
	defer admin.Close()
	if _, err := admin.Exec(ctx, "CREATE SCHEMA "+schema); err != nil {
		t.Fatal(err)
	}
	defer admin.Exec(context.Background(), "DROP SCHEMA "+schema+" CASCADE")
	dsn := url + "&search_path=" + schema

	open := func() *Store {
		t.Helper()
		b, err := OpenPG(ctx, dsn, "auto")
		if err != nil {
			t.Fatal(err)
		}
		s, err := Open(ctx, seed, b, DirBlobs{Dir: t.TempDir()})
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(s.Close)
		return s
	}
	a, b := open(), open() // the second loads what the first seeded
	base := len(a.Changes("", 1000))

	const perReplica = 10
	var wg sync.WaitGroup
	errs := make(chan error, 2*perReplica)
	for r, s := range []*Store{a, b} {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i := range perReplica {
				_, err := s.CreateSite("admin", SiteInput{Kind: wire.SiteStation, NetworkCode: "XX",
					Code: fmt.Sprintf("R%d%02d", r, i), Name: "Replica test", Monitors: []string{"volcano1"}, Lon: 100.4, Lat: -7.5})
				if err != nil {
					errs <- err
				}
			}
		}()
	}
	wg.Wait()
	close(errs)
	for err := range errs {
		t.Fatal(err)
	}

	for name, s := range map[string]*Store{"a": a, "b": b} {
		doc, err := s.Snapshot()
		if err != nil {
			t.Fatal(err)
		}
		n := 0
		for _, site := range doc.Sites {
			if site.DisplayName == "Replica test" {
				n++
			}
		}
		if n != 2*perReplica {
			t.Errorf("replica %s sees %d new sites, want %d", name, n, 2*perReplica)
		}
		if got := len(s.Changes("", 1000)) - base; got != 2*perReplica {
			t.Errorf("replica %s: %d new change-log entries, want %d", name, got, 2*perReplica)
		}
		if idx, err := s.VerifyChain(); err != nil || idx != -1 {
			t.Errorf("replica %s: chain broken at %d: %v", name, idx, err)
		}
	}
}
