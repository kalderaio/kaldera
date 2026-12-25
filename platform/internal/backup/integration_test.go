package backup

import (
	"context"
	"net/http"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/archive"
	"github.com/openkaldera/kaldera/platform/internal/clickhouse"
	"github.com/openkaldera/kaldera/platform/internal/objectstore"
	"github.com/openkaldera/kaldera/shared/mseed3"
)

// These tests DROP the ClickHouse tables and empty buckets: run them only through scripts/e2e/backup.sh, whose variables
// differ from the other tests' so that they never reach the local stack.
func drillStore(t *testing.T, bucket string) (*objectstore.Bucket, objectstore.Config) {
	t.Helper()
	ep := os.Getenv("BACKUP_DRILL_S3")
	if ep == "" {
		t.Skip("run scripts/e2e/backup.sh")
	}
	cfg := objectstore.Config{Endpoint: ep, Bucket: bucket, AccessKey: "kaldera-dev", SecretKey: "kaldera-dev-secret", Region: "us-east-1"}
	b, err := objectstore.New(context.Background(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	return b, cfg
}

func TestDrillArchiveAndClickHouse(t *testing.T) {
	ctx := context.Background()
	src, srcCfg := drillStore(t, "waveforms")
	dst, cfg := drillStore(t, "offsite")
	cfg.Endpoint = os.Getenv("BACKUP_DRILL_S3_FROM_CLICKHOUSE")
	db := clickhouse.New(os.Getenv("BACKUP_DRILL_CLICKHOUSE"), "kaldera", "kaldera-dev")
	if err := db.EnsureSchema(ctx); err != nil {
		t.Fatal(err)
	}
	objs, err := archive.NewS3Objects(ctx, srcCfg)
	if err != nil {
		t.Fatal(err)
	}
	arc := &archive.S3{Objects: objs, Idx: &archive.CHIndex{DB: db}, Prefix: "waveforms/"}
	sid, day := "FDSN:XX_ST01_00_H_H_Z", time.Date(2026, 11, 28, 0, 0, 0, 0, time.UTC)
	add := func(sec int) {
		t.Helper()
		b, err := mseed3.Encode(&mseed3.Record{SID: sid, Start: day.Add(time.Duration(sec) * time.Second), SampleRate: 100, Samples: []int32{int32(sec), 2, 3}})
		if err != nil {
			t.Fatal(err)
		}
		if err := arc.Add(ctx, [][]byte{b}); err != nil {
			t.Fatal(err)
		}
	}
	read := func(want int) {
		t.Helper()
		recs, err := arc.ReadRange(ctx, sid, day, day.Add(time.Hour))
		if err != nil || len(recs) != want {
			t.Fatalf("the archive reads %d records, want %d: %v", len(recs), want, err)
		}
		for i, r := range recs {
			if r.Samples[0] != int32(i) {
				t.Fatalf("record %d holds %v", i, r.Samples)
			}
		}
	}
	drop := func() {
		t.Helper()
		for _, table := range []string{"observations", "waveform_index", "segment_index", "qc_minute", "qc_soh", "qc_psd", "retention_applied", "schema_migrations"} {
			if err := db.Exec(ctx, "DROP TABLE IF EXISTS "+table+" SYNC"); err != nil {
				t.Fatal(err)
			}
		}
	}

	now := time.Now().UTC().Truncate(time.Second)
	ch := &ClickHouse{DB: db, Database: "default", Store: dst, Target: cfg, Prefix: "clickhouse/", FullEvery: 7 * 24 * time.Hour,
		Keep: 30 * 24 * time.Hour, Poll: 200 * time.Millisecond, Now: func() time.Time { return now }}
	add(0)
	full, _, err := ch.Run(ctx)
	if err != nil || !strings.HasSuffix(full.Name, "-full") {
		t.Fatal(full, err)
	}
	add(1)
	now = now.Add(24 * time.Hour)
	inc, _, err := ch.Run(ctx)
	if err != nil || !inc.Full.Equal(full.At) || inc.Name == full.Name {
		t.Fatal(inc, err)
	}
	cp := &Copier{Src: src, Dst: dst, Name: "waveforms", Prefix: "waveforms/", Keep: time.Hour, Immutable: true}
	if st, err := cp.Run(ctx); err != nil || st.Copied != 2 {
		t.Fatalf("copy %+v %v", st, err)
	}
	if st, err := cp.Run(ctx); err != nil || st.Copied != 0 {
		t.Fatalf("second copy %+v %v", st, err)
	}
	if v, err := cp.Verify(ctx, 10); err != nil || v.Read != 2 || len(v.Differ) != 0 || v.Absent != 0 {
		t.Fatalf("verify %+v %v", v, err)
	}

	if _, err := ch.Restore(ctx, "latest"); err == nil {
		t.Fatal("restored over live tables")
	} else {
		t.Log("over live tables:", err)
	}
	read(2)

	drop()
	list, err := src.List(ctx, "")
	if err != nil {
		t.Fatal(err)
	}
	for _, o := range list {
		if err := src.Delete(ctx, o.Key); err != nil {
			t.Fatal(err)
		}
	}
	if st, err := cp.Restore(ctx); err != nil || st.Copied != 2 {
		t.Fatalf("restore %+v %v", st, err)
	}
	if s, err := ch.Restore(ctx, "latest"); err != nil || s.Name != inc.Name {
		t.Fatal(s, err)
	}
	read(2)
	if err := db.CheckSchema(ctx); err != nil {
		t.Fatalf("the restored schema: %v", err)
	}
	drop()
	if _, err := ch.Restore(ctx, full.Name); err != nil {
		t.Fatal(err)
	}
	read(1)

	drop()
	if err := db.EnsureSchema(ctx); err != nil {
		t.Fatal(err)
	}
	read(0)
	if st, err := arc.Reindex(ctx, archive.ReindexOptions{}); err != nil || st.Records != 2 {
		t.Fatalf("reindex %+v %v", st, err)
	}
	read(2)
	// Indexing after a compaction must not bring the joined objects back.
	add(2)
	if _, err := arc.CompactDay(ctx, day); err != nil {
		t.Fatal(err)
	}
	if _, err := arc.Reindex(ctx, archive.ReindexOptions{}); err != nil {
		t.Fatal(err)
	}
	read(3)

	now = now.Add(40 * 24 * time.Hour)
	if s, n, err := ch.Run(ctx); err != nil || n != 0 || !strings.HasSuffix(s.Name, "-full") {
		t.Fatal(s, n, err)
	}
	now = now.Add(31 * 24 * time.Hour)
	if _, n, err := ch.Run(ctx); err != nil || n != 2 {
		t.Fatalf("deleted %d backups, want the old full one and its increment: %v", n, err)
	}
	if sets, err := ch.List(ctx); err != nil || len(sets) != 2 {
		t.Fatal(sets, err)
	}
}

func TestDrillOpenBaoSnapshot(t *testing.T) {
	ctx := context.Background()
	dst, _ := drillStore(t, "offsite")
	b := &OpenBao{URL: os.Getenv("BACKUP_DRILL_BAO"), Token: os.Getenv("BACKUP_DRILL_BAO_TOKEN"), HTTP: http.DefaultClient,
		Store: dst, Prefix: "openbao/", Keep: time.Hour}
	key, size, _, err := b.Run(ctx)
	if err != nil {
		t.Fatal(err)
	}
	r, err := dst.Open(ctx, key)
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()
	f, err := os.Create(os.Getenv("BACKUP_DRILL_SNAPSHOT"))
	if err != nil {
		t.Fatal(err)
	}
	if n, err := f.ReadFrom(r); err != nil || n != size {
		t.Fatal(n, size, err)
	}
	if err := f.Close(); err != nil {
		t.Fatal(err)
	}
}
