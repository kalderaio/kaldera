package clickhouse

import (
	"context"
	"os"
	"testing"

	"github.com/openkaldera/kaldera/platform/internal/migrate"
)

func TestMigrationsLoad(t *testing.T) {
	if _, err := Migrations(); err != nil {
		t.Fatal(err)
	}
}

// Against a real ClickHouse (TEST_CLICKHOUSE_URL, e.g. http://localhost:18123 with the local stack):
// applying twice is a no-op, and the check passes afterwards.
func TestEnsureSchemaTwice(t *testing.T) {
	url := os.Getenv("TEST_CLICKHOUSE_URL")
	if url == "" {
		t.Skip("TEST_CLICKHOUSE_URL not set")
	}
	c := New(url, "kaldera", "kaldera-dev")
	ctx := context.Background()
	for i := 0; i < 2; i++ {
		if err := c.EnsureSchema(ctx); err != nil {
			t.Fatalf("run %d: %v", i+1, err)
		}
	}
	if err := c.CheckSchema(ctx); err != nil {
		t.Fatal(err)
	}
}

// The ClickHouse migrations are linted only when applied; check them here so a bad file fails the build, not a deploy.
func TestMigrationsLint(t *testing.T) {
	ms, err := Migrations()
	if err != nil {
		t.Fatal(err)
	}
	for _, m := range ms {
		if err := migrate.Lint(m, migrate.ClickHouse); err != nil {
			t.Error(err)
		}
	}
}
