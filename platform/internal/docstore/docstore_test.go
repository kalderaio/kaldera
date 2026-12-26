package docstore

import (
	"context"
	"embed"
	"errors"
	"io/fs"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

//go:embed testdata/migrations/*.sql
var testFiles embed.FS

type thing struct {
	ID     string `json:"id"`
	Owner  string `json:"owner"`
	Due    string `json:"due"`
	At     string `json:"at"`
	Sealed bool   `json:"sealed"`
}

var (
	kThings = Kind{Table: "docstoretest_things", Cols: []string{"owner", "due", "sort_at"}, Order: "sort_at", Index: func(v any) map[string]string {
		x := v.(*thing)
		return map[string]string{"owner": x.Owner, "due": x.Due, "sort_at": x.At}
	}}
	kPlain = Kind{Table: "docstoretest_plain"}
)

// eachStore runs a check against the memory store and, when TEST_POSTGRES_URL is set, against PostgreSQL.
func eachStore(t *testing.T, check func(t *testing.T, s Store)) {
	t.Run("memory", func(t *testing.T) { check(t, NewMemory()) })
	t.Run("postgres", func(t *testing.T) {
		dsn := os.Getenv("TEST_POSTGRES_URL")
		if dsn == "" {
			t.Skip("TEST_POSTGRES_URL is not set")
		}
		check(t, openTest(t, dsn))
	})
}

func openTest(t *testing.T, dsn string) *Postgres {
	t.Helper()
	ctx := context.Background()
	files, err := fs.Sub(testFiles, "testdata")
	if err != nil {
		t.Fatal(err)
	}
	schema := Schema{Service: "docstoretest", Files: files, MigrateLock: 0x74657374, WriteLock: 0x74657375}
	drop := func() {
		pool, err := pgxpool.New(ctx, dsn)
		if err != nil {
			t.Fatal(err)
		}
		defer pool.Close()
		if _, err := pool.Exec(ctx, "DROP TABLE IF EXISTS docstoretest_things, docstoretest_plain, "+schema.MigrationTable()); err != nil {
			t.Fatal(err)
		}
	}
	drop()
	s, err := schema.Open(ctx, dsn, "auto")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { s.Close(); drop() })
	return s
}

func write(t *testing.T, s Store, fn func(t Tx)) {
	t.Helper()
	if err := s.Write(context.Background(), func(x Tx) error { fn(x); return nil }); err != nil {
		t.Fatal(err)
	}
}

func ids(t *testing.T, s Store, k Kind, q Query) string {
	t.Helper()
	var list []thing
	if err := s.Read(context.Background(), func(x Tx) error { x.List(k, q, &list); return nil }); err != nil {
		t.Fatal(err)
	}
	if list == nil {
		t.Fatal("an empty list must not be nil")
	}
	out := make([]string, len(list))
	for i, x := range list {
		out[i] = x.ID
	}
	return strings.Join(out, " ")
}

func TestListSelectsAndOrders(t *testing.T) {
	eachStore(t, func(t *testing.T, s Store) {
		if got := ids(t, s, kThings, Query{}); got != "" {
			t.Fatalf("empty store: %q", got)
		}
		write(t, s, func(x Tx) {
			for _, th := range []thing{{ID: "a", Owner: "ana", At: "1", Due: "7"}, {ID: "b", Owner: "budi", At: "2", Due: "5"},
				{ID: "c", Owner: "ana", At: "3"}, {ID: "e", Owner: "ana", At: "4", Due: "9"}, {ID: "d", Owner: "ana", At: "4", Due: "5"}} {
				x.Put(kThings, th.ID, &th)
				x.Put(kPlain, th.ID, &th)
			}
		})
		for _, c := range []struct {
			name string
			k    Kind
			q    Query
			want string
		}{
			{"newest first, ties by id", kThings, Query{}, "d e c b a"},
			{"by id without an order", kPlain, Query{}, "a b c d e"},
			{"where", kThings, Query{Where: map[string]string{"owner": "ana"}}, "d e c a"},
			{"match leaves out empty values", kThings, Match("owner", "budi", "due", ""), "b"},
			{"an empty value in where is a value", kThings, Query{Where: map[string]string{"due": ""}}, "c"},
			{"before and limit", kThings, Query{Before: "4", Limit: 2}, "c b"},
			{"from is included, to is not", kThings, Query{From: "2", To: "4"}, "c b"},
			{"due, soonest first", kThings, Query{Due: &Due{Col: "due", By: "7"}}, "b d a"},
		} {
			if got := ids(t, s, c.k, c.q); got != c.want {
				t.Errorf("%s: %q, want %q", c.name, got, c.want)
			}
		}
	})
}

func TestWriteSeesItsOwnChanges(t *testing.T) {
	eachStore(t, func(t *testing.T, s Store) {
		write(t, s, func(x Tx) { x.Put(kPlain, "a", &thing{ID: "a"}); x.Put(kPlain, "b", &thing{ID: "b"}) })
		write(t, s, func(x Tx) {
			x.Put(kPlain, "a", &thing{ID: "a", Owner: "new"})
			x.Del(kPlain, "b", "missing")
			x.Del(kPlain)
			if a, ok := Get[thing](x, kPlain, "a"); !ok || a.Owner != "new" {
				t.Errorf("a: %+v %v", a, ok)
			}
			if _, ok := Get[thing](x, kPlain, "b"); ok {
				t.Error("b is still there")
			}
			var list []thing
			if x.List(kPlain, Query{}, &list); len(list) != 1 {
				t.Errorf("list: %+v", list)
			}
		})
	})
}

func TestFailedWriteChangesNothing(t *testing.T) {
	eachStore(t, func(t *testing.T, s Store) {
		ctx := context.Background()
		refused := errors.New("refused")
		if err := s.Write(ctx, func(x Tx) error { x.Put(kPlain, "a", &thing{ID: "a"}); return refused }); !errors.Is(err, refused) {
			t.Fatalf("error: %v", err)
		}
		func() {
			defer func() {
				if v := recover(); v != "a rule" {
					t.Errorf("panic: %v", v)
				}
			}()
			_ = s.Write(ctx, func(x Tx) error { x.Put(kPlain, "a", &thing{ID: "a"}); panic("a rule") })
		}()
		if got := ids(t, s, kPlain, Query{}); got != "" {
			t.Fatalf("kept %q", got)
		}
		write(t, s, func(x Tx) { x.Put(kPlain, "b", &thing{ID: "b"}) })
	})
}

// A storage failure inside a transaction must come back as an error: background jobs do not recover from panics.
func TestStorageFailureIsReturned(t *testing.T) {
	eachStore(t, func(t *testing.T, s Store) {
		ctx := context.Background()
		var failed Error
		if err := s.Read(ctx, func(x Tx) error { x.Put(kPlain, "a", &thing{ID: "a"}); return nil }); !errors.As(err, &failed) {
			t.Errorf("a write in a read: %v", err)
		}
		write(t, s, func(x Tx) { x.Put(kPlain, "a", &thing{ID: "a"}) })
		if err := s.Read(ctx, func(x Tx) error { x.Get(kPlain, "a", new(int)); return nil }); !errors.As(err, &failed) {
			t.Errorf("a document that does not decode: %v", err)
		}
		if err := s.Write(ctx, func(x Tx) error { x.Put(kPlain, "b", func() {}); return nil }); !errors.As(err, &failed) {
			t.Errorf("a document that does not encode: %v", err)
		}
	})
}

func TestRunPanicsWithTheFailure(t *testing.T) {
	defer func() {
		if _, ok := recover().(Error); !ok {
			t.Error("want an Error")
		}
	}()
	Run(context.Background(), NewMemory().Read, func(x Tx) { x.Del(kPlain, "a") })
}

func TestFrozenInMemory(t *testing.T) {
	k := kPlain
	k.Index = func(v any) map[string]string {
		if v.(*thing).Sealed {
			return map[string]string{"sealed": "1"}
		}
		return nil
	}
	k.Frozen = func(cols map[string]string) bool { return cols["sealed"] == "1" }
	s := NewMemory()
	write(t, s, func(x Tx) { x.Put(k, "a", &thing{ID: "a"}); x.Put(k, "a", &thing{ID: "a", Sealed: true}) })
	for name, change := range map[string]func(Tx){"put": func(x Tx) { x.Put(k, "a", &thing{ID: "a"}) }, "del": func(x Tx) { x.Del(k, "a") }} {
		if err := s.Write(context.Background(), func(x Tx) error { change(x); return nil }); !errors.Is(err, ErrFrozen) {
			t.Errorf("%s: %v", name, err)
		}
	}
}

func TestOpenRefusesAnUnknownMode(t *testing.T) {
	dsn := os.Getenv("TEST_POSTGRES_URL")
	if dsn == "" {
		t.Skip("TEST_POSTGRES_URL is not set")
	}
	files, _ := fs.Sub(testFiles, "testdata")
	if _, err := (Schema{Service: "docstoretest", Files: files}).Open(context.Background(), dsn, "maybe"); err == nil || !strings.Contains(err.Error(), "auto or check") {
		t.Fatal(err)
	}
}

func TestBetween(t *testing.T) {
	at := time.Date(2026, 1, 2, 3, 4, 5, 0, time.FixedZone("", 7*3600))
	q := Match("a", "b").Between(at, at.Add(time.Second)).Top(3)
	if q.From != "2026-01-01T20:04:05.000000Z" || q.To != "2026-01-01T20:04:06.000000Z" || q.Limit != 3 {
		t.Fatalf("%+v", q)
	}
}
