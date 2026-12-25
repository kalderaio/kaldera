package migrate

// Integration tests against a real PostgreSQL. They run when TEST_POSTGRES_URL is set, for example with the local
// stack: TEST_POSTGRES_URL=postgres://iam:iam-dev@localhost:15432/iam?sslmode=disable go test ./internal/migrate
// Each test works in its own schema and uses its own advisory lock key.

import (
	"context"
	"errors"
	"fmt"
	"math/rand/v2"
	"os"
	"sync"
	"testing"
	"testing/fstest"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

func testPool(t *testing.T) (*pgxpool.Pool, int64) {
	t.Helper()
	url := os.Getenv("TEST_POSTGRES_URL")
	if url == "" {
		t.Skip("TEST_POSTGRES_URL not set")
	}
	ctx := context.Background()
	schema := fmt.Sprintf("migtest_%d", rand.Uint32())
	admin, err := pgxpool.New(ctx, url)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := admin.Exec(ctx, "CREATE SCHEMA "+schema); err != nil {
		t.Fatal(err)
	}
	cfg, err := pgxpool.ParseConfig(url)
	if err != nil {
		t.Fatal(err)
	}
	cfg.ConnConfig.RuntimeParams["search_path"] = schema
	cfg.MaxConns = 10
	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		pool.Close()
		admin.Exec(context.Background(), "DROP SCHEMA "+schema+" CASCADE")
		admin.Close()
	})
	return pool, int64(rand.Uint32())
}

func mustLoad(t *testing.T, m map[string]string) []Migration {
	t.Helper()
	fs := fstest.MapFS{}
	for k, v := range m {
		fs["m/"+k] = &fstest.MapFile{Data: []byte(v)}
	}
	ms, err := Load(fs, "m")
	if err != nil {
		t.Fatal(err)
	}
	return ms
}

var base = map[string]string{
	"0001_users.sql": "CREATE TABLE IF NOT EXISTS users (id bigserial PRIMARY KEY, email text NOT NULL);",
	"0002_name.sql":  "ALTER TABLE users ADD COLUMN display_name text NOT NULL DEFAULT '';",
}

func TestUpIdempotentAndStatus(t *testing.T) {
	pool, key := testPool(t)
	ctx := context.Background()
	pg := &PG{Pool: pool, LockKey: key}
	ms := mustLoad(t, base)
	if err := pg.Check(ctx, ms); !errors.Is(err, ErrPending) {
		t.Fatalf("check before up: %v", err)
	}
	got, err := pg.Up(ctx, ms)
	if err != nil || len(got) != 2 {
		t.Fatalf("up: %v %v", got, err)
	}
	got, err = pg.Up(ctx, ms)
	if err != nil || len(got) != 0 {
		t.Fatalf("second up: %v %v", got, err)
	}
	if err := pg.Check(ctx, ms); err != nil {
		t.Fatal(err)
	}
	st, _ := pg.Status(ctx, ms)
	if st.Current != 2 || len(st.Pending) != 0 {
		t.Fatalf("%+v", st)
	}
}

func TestFailedMigrationRollsBack(t *testing.T) {
	pool, key := testPool(t)
	ctx := context.Background()
	pg := &PG{Pool: pool, LockKey: key}
	m := map[string]string{"0001_users.sql": base["0001_users.sql"],
		"0002_broken.sql": "CREATE TABLE IF NOT EXISTS half (id int);\nSELECT * FROM no_such_table;"}
	if _, err := pg.Up(ctx, mustLoad(t, m)); err == nil {
		t.Fatal("broken migration succeeded")
	}
	var exists bool
	pool.QueryRow(ctx, "SELECT to_regclass('half') IS NOT NULL").Scan(&exists)
	if exists {
		t.Fatal("a statement of the failed migration was kept")
	}
	st, _ := pg.Status(ctx, mustLoad(t, m))
	if st.Current != 1 {
		t.Fatalf("version %d after failure, want 1", st.Current)
	}
}

func TestDriftRefused(t *testing.T) {
	pool, key := testPool(t)
	ctx := context.Background()
	pg := &PG{Pool: pool, LockKey: key}
	if _, err := pg.Up(ctx, mustLoad(t, base)); err != nil {
		t.Fatal(err)
	}
	edited := map[string]string{"0001_users.sql": base["0001_users.sql"] + "\n-- edited after release", "0002_name.sql": base["0002_name.sql"]}
	if _, err := pg.Up(ctx, mustLoad(t, edited)); !errors.Is(err, ErrDrift) {
		t.Fatalf("up with edited migration: %v", err)
	}
	if err := pg.Check(ctx, mustLoad(t, edited)); !errors.Is(err, ErrDrift) {
		t.Fatalf("check with edited migration: %v", err)
	}
}

func TestOlderBinary(t *testing.T) {
	pool, key := testPool(t)
	ctx := context.Background()
	pg := &PG{Pool: pool, LockKey: key}
	if _, err := pg.Up(ctx, mustLoad(t, base)); err != nil {
		t.Fatal(err)
	}
	older := mustLoad(t, map[string]string{"0001_users.sql": base["0001_users.sql"]})
	if err := pg.Check(ctx, older); err != nil {
		t.Fatalf("an older replica must keep running during a rolling deploy: %v", err)
	}
	if _, err := pg.Up(ctx, older); !errors.Is(err, ErrAhead) {
		t.Fatalf("an older binary must not migrate: %v", err)
	}
}

func TestConcurrentUp(t *testing.T) {
	pool, key := testPool(t)
	ctx := context.Background()
	ms := mustLoad(t, base)
	var wg sync.WaitGroup
	var mu sync.Mutex
	total := 0
	var errs []error
	for i := 0; i < 6; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			got, err := (&PG{Pool: pool, LockKey: key}).Up(ctx, ms)
			mu.Lock()
			defer mu.Unlock()
			total += len(got)
			if err != nil {
				errs = append(errs, err)
			}
		}()
	}
	wg.Wait()
	if len(errs) > 0 || total != 2 {
		t.Fatalf("six concurrent migrators applied %d migrations (want 2), errors %v", total, errs)
	}
}

func TestLockWaitGivesUp(t *testing.T) {
	pool, key := testPool(t)
	ctx := context.Background()
	holder, err := pool.Acquire(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer holder.Release()
	holder.Exec(ctx, "SELECT pg_advisory_lock($1)", key)
	defer holder.Exec(ctx, "SELECT pg_advisory_unlock($1)", key)
	_, err = (&PG{Pool: pool, LockKey: key, LockWait: time.Second}).Up(ctx, mustLoad(t, base))
	if !errors.Is(err, ErrLocked) {
		t.Fatalf("up while locked: %v", err)
	}
}

// A migration that cannot get its table lock fails fast instead of queueing live traffic behind it.
func TestLockTimeoutProtectsTraffic(t *testing.T) {
	pool, key := testPool(t)
	ctx := context.Background()
	pg := &PG{Pool: pool, LockKey: key, LockTimeout: 300 * time.Millisecond}
	if _, err := pg.Up(ctx, mustLoad(t, map[string]string{"0001_users.sql": base["0001_users.sql"]})); err != nil {
		t.Fatal(err)
	}
	tx, err := pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(ctx)
	if _, err := tx.Exec(ctx, "LOCK TABLE users IN ACCESS SHARE MODE"); err != nil { // a long-running reader
		t.Fatal(err)
	}
	start := time.Now()
	_, err = pg.Up(ctx, mustLoad(t, base)) // ALTER TABLE needs ACCESS EXCLUSIVE
	if !IsLockTimeout(err) {
		t.Fatalf("want a lock timeout, got %v", err)
	}
	if time.Since(start) > 5*time.Second {
		t.Fatal("migration waited too long for its lock")
	}
}

func TestNoTransactionConcurrentIndex(t *testing.T) {
	pool, key := testPool(t)
	ctx := context.Background()
	m := map[string]string{"0001_users.sql": base["0001_users.sql"],
		"0002_idx.sql": "-- migrate:no-transaction\nCREATE INDEX CONCURRENTLY IF NOT EXISTS users_email ON users (email);"}
	pg := &PG{Pool: pool, LockKey: key}
	if _, err := pg.Up(ctx, mustLoad(t, m)); err != nil {
		t.Fatal(err)
	}
	var n int
	pool.QueryRow(ctx, "SELECT count(*) FROM pg_indexes WHERE indexname = 'users_email'").Scan(&n)
	if n != 1 {
		t.Fatal("index not created")
	}
}
