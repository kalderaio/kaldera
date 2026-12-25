package archive

import (
	"context"
	"fmt"
	"math/rand/v2"
	"os"
	"testing"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/clickhouse"
)

// Against a real S3 store and ClickHouse, with the local stack:
//
//	TEST_S3_ENDPOINT=localhost:18333 TEST_CLICKHOUSE_URL=http://localhost:18123 go test ./internal/archive
func TestS3Integration(t *testing.T) {
	ep, chURL := os.Getenv("TEST_S3_ENDPOINT"), os.Getenv("TEST_CLICKHOUSE_URL")
	if ep == "" || chURL == "" {
		t.Skip("TEST_S3_ENDPOINT and TEST_CLICKHOUSE_URL not set")
	}
	ctx := context.Background()
	ch := clickhouse.New(chURL, "kaldera", "kaldera-dev")
	if err := ch.EnsureSchema(ctx); err != nil {
		t.Fatal(err)
	}
	objs, err := NewS3Objects(ctx, S3Config{Endpoint: ep, Bucket: "kaldera-test", AccessKey: "kaldera-dev", SecretKey: "kaldera-dev-secret", Region: "us-east-1"})
	if err != nil {
		t.Fatal(err)
	}
	s := &S3{Objects: objs, Idx: &CHIndex{DB: ch}, Prefix: "test/"}
	sid := fmt.Sprintf("FDSN:XX_T%04d_00_H_H_Z", rand.IntN(10000)) // a fresh stream per run
	batch := [][]byte{rec(t, sid, 0, 1), rec(t, sid, 1, 2), rec(t, sid, 1, 2), rec(t, sid, 2, 3)}
	if err := s.Add(ctx, batch); err != nil {
		t.Fatal(err)
	}
	if err := s.Add(ctx, batch); err != nil { // replay
		t.Fatal(err)
	}
	if st := s.Stats(); st.Added != 3 || st.Duplicates != 5 {
		t.Fatalf("stats %+v", st)
	}
	got, err := s.ReadRange(ctx, sid, t0, t0.Add(3*time.Second))
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 3 || got[1].Samples[0] != 2 {
		t.Fatalf("read %d records", len(got))
	}

	// A second flush makes the day two objects; compaction makes it one, and reads return the same records.
	if err := s.Add(ctx, [][]byte{rec(t, sid, 3, 4)}); err != nil {
		t.Fatal(err)
	}
	cs, err := s.CompactDay(ctx, t0)
	if err != nil {
		t.Fatal(err)
	}
	if cs.Compacted < 1 || cs.ObjectsDeleted != 2 {
		t.Fatalf("compaction %+v", cs)
	}
	after, err := s.ReadRange(ctx, sid, t0, t0.Add(4*time.Second))
	if err != nil || len(after) != 4 || after[3].Samples[0] != 4 {
		t.Fatalf("after compaction: %d records, %v", len(after), err)
	}
	if again, _ := s.CompactDay(ctx, t0); again.ObjectsDeleted != 0 {
		t.Fatalf("second compaction deleted objects: %+v", again)
	}
}
