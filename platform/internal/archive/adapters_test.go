package archive

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"github.com/openkaldera/kaldera/platform/internal/clickhouse"
)

// fakeLedgerCH is a ClickHouse HTTP endpoint that records every statement and reports the migrations in its ledger.
type fakeLedgerCH struct {
	mu      sync.Mutex
	applied bool // the migration Job has run
	stmts   []string
}

func (f *fakeLedgerCH) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	body, _ := io.ReadAll(r.Body)
	sql := string(body)
	if sql == "" {
		sql = r.URL.Query().Get("query")
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	f.stmts = append(f.stmts, sql)
	if strings.Contains(sql, "FROM schema_migrations") && f.applied {
		ms, _ := clickhouse.Migrations()
		enc := json.NewEncoder(w)
		for _, m := range ms {
			_ = enc.Encode(map[string]any{"version": m.Version, "name": m.Name, "checksum": m.Checksum})
		}
	}
}

func (f *fakeLedgerCH) created(table string) bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	for _, s := range f.stmts {
		if strings.Contains(s, "CREATE TABLE IF NOT EXISTS "+table) {
			return true
		}
	}
	return false
}

func newIndexed(t *testing.T, f *fakeLedgerCH) *S3 {
	srv := httptest.NewServer(f)
	t.Cleanup(srv.Close)
	return &S3{Idx: &CHIndex{DB: clickhouse.New(srv.URL, "u", "p")}}
}

func TestPrepareIndexAutoApplies(t *testing.T) {
	for _, mode := range []string{"", "auto"} {
		f := &fakeLedgerCH{}
		if err := newIndexed(t, f).PrepareIndex(context.Background(), mode); err != nil {
			t.Fatalf("mode %q: %v", mode, err)
		}
		if !f.created("waveform_index") {
			t.Fatalf("mode %q: waveform_index not created", mode)
		}
	}
}

func TestPrepareIndexCheckNeverMigrates(t *testing.T) {
	f := &fakeLedgerCH{}
	s := newIndexed(t, f)
	if err := s.PrepareIndex(context.Background(), "check"); err == nil {
		t.Fatal("check passed with every migration pending")
	}
	if f.created("waveform_index") {
		t.Fatal("check mode created the index")
	}
	f.applied = true
	if err := s.PrepareIndex(context.Background(), "check"); err != nil {
		t.Fatalf("check after the migration Job: %v", err)
	}
	if f.created("waveform_index") {
		t.Fatal("check mode created the index")
	}
}

func TestPrepareIndexRefusesUnknownMode(t *testing.T) {
	if err := newIndexed(t, &fakeLedgerCH{}).PrepareIndex(context.Background(), "chec"); err == nil {
		t.Fatal("unknown mode accepted")
	}
}

func TestPrepareIndexWithoutClickHouse(t *testing.T) {
	if err := (&S3{}).PrepareIndex(context.Background(), "check"); err != nil {
		t.Fatal(err)
	}
}
