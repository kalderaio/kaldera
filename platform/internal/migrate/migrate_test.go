package migrate

import (
	"errors"
	"strings"
	"testing"
	"testing/fstest"
)

func files(m map[string]string) fstest.MapFS {
	fs := fstest.MapFS{}
	for k, v := range m {
		fs["m/"+k] = &fstest.MapFile{Data: []byte(v)}
	}
	return fs
}

func TestLoadLayout(t *testing.T) {
	ms, err := Load(files(map[string]string{
		"0001_init.sql": "CREATE TABLE IF NOT EXISTS a (id int);",
		"0002_more.sql": "-- migrate:no-transaction\nCREATE INDEX CONCURRENTLY IF NOT EXISTS a_id ON a (id);",
		"README.md":     "ignored",
	}), "m")
	if err != nil {
		t.Fatal(err)
	}
	if len(ms) != 2 || ms[1].Version != 2 || !ms[1].NoTx || ms[0].Checksum == "" {
		t.Fatalf("%+v", ms)
	}
	for name, fs := range map[string]fstest.MapFS{
		"gap":          files(map[string]string{"0001_a.sql": "SELECT 1;", "0003_c.sql": "SELECT 1;"}),
		"bad name":     files(map[string]string{"0001_A-b.sql": "SELECT 1;"}),
		"empty":        files(map[string]string{"0001_a.sql": "-- nothing here\n"}),
		"directive":    files(map[string]string{"0001_a.sql": "-- migrate:yolo\nSELECT 1;"}),
		"unknown rule": files(map[string]string{"0001_a.sql": "-- migrate:allow everything\nSELECT 1;"}),
	} {
		if _, err := Load(fs, "m"); !errors.Is(err, ErrLayout) {
			t.Errorf("%s: %v, want ErrLayout", name, err)
		}
	}
}

func TestChecksumIgnoresLineEndings(t *testing.T) {
	a, _ := parse(1, "a", "SELECT 1;\n")
	b, _ := parse(1, "a", "SELECT 1;\r\n")
	if a.Checksum != b.Checksum {
		t.Fatal("CRLF changed the checksum")
	}
}

func TestLint(t *testing.T) {
	bad := map[string]string{
		"destructive":                 "ALTER TABLE users DROP COLUMN email;",
		"rename":                      "ALTER TABLE users RENAME COLUMN a TO b;",
		"rewrite":                     "ALTER TABLE users ALTER COLUMN id TYPE bigint;",
		"not-null-without-default":    "ALTER TABLE users ADD COLUMN x text NOT NULL;",
		"blocking-index":              "CREATE INDEX users_email ON users (email);",
		"concurrently-in-transaction": "CREATE INDEX CONCURRENTLY users_email ON users (email);",
	}
	for rule, sql := range bad {
		m, _ := parse(1, "x", sql)
		err := Lint(m, Postgres)
		if !errors.Is(err, ErrLint) || !strings.Contains(err.Error(), rule) {
			t.Errorf("%s: %v", rule, err)
		}
		allowed, _ := parse(1, "x", "-- migrate:allow "+rule+"\n"+sql)
		if err := Lint(allowed, Postgres); err != nil && strings.Contains(err.Error(), rule+":") {
			t.Errorf("%s still reported when allowed: %v", rule, err)
		}
	}
	for _, sql := range []string{"TRUNCATE users;", "SELECT 1; truncate TABLE users;", "DO $$ BEGIN\n  TRUNCATE users; END $$;"} {
		m, _ := parse(1, "x", sql)
		if err := Lint(m, Postgres); !errors.Is(err, ErrLint) {
			t.Errorf("%s: %v", sql, err)
		}
	}
	good := []string{
		"CREATE TRIGGER keep BEFORE TRUNCATE ON t FOR EACH STATEMENT EXECUTE FUNCTION refuse();",
		"CREATE TABLE IF NOT EXISTS t (id int);",
		"ALTER TABLE users ADD COLUMN x text NOT NULL DEFAULT '';",
		"ALTER TABLE users ADD COLUMN y text;",
		"-- a comment that says DROP TABLE users\nSELECT 1;",
	}
	for _, sql := range good {
		m, _ := parse(1, "x", sql)
		if err := Lint(m, Postgres); err != nil {
			t.Errorf("%q: %v", sql, err)
		}
	}
	noTx, _ := parse(1, "x", "-- migrate:no-transaction\nCREATE INDEX CONCURRENTLY idx ON t (a);")
	if err := Lint(noTx, Postgres); err == nil || !strings.Contains(err.Error(), "non-idempotent") {
		t.Errorf("no-transaction without IF NOT EXISTS: %v", err)
	}
	ch, _ := parse(1, "x", "CREATE TABLE t (a UInt8) ENGINE = MergeTree ORDER BY a;")
	if err := Lint(ch, ClickHouse); err == nil || !strings.Contains(err.Error(), "non-idempotent") {
		t.Errorf("ClickHouse CREATE TABLE without IF NOT EXISTS: %v", err)
	}
	chOK, _ := parse(1, "x", "CREATE TABLE IF NOT EXISTS t (a UInt8) ENGINE = MergeTree ORDER BY a;\nALTER TABLE t ADD COLUMN IF NOT EXISTS b String;")
	if err := Lint(chOK, ClickHouse); err != nil {
		t.Errorf("idempotent ClickHouse migration refused: %v", err)
	}
}

func TestSplitStatements(t *testing.T) {
	sql := `CREATE TABLE a (s text DEFAULT 'x;y');
-- comment; with semicolon
CREATE FUNCTION f() RETURNS int AS $body$ SELECT 1; $body$ LANGUAGE sql;
/* block; comment */ SELECT 'it''s; fine';
;`
	got := SplitStatements(sql)
	if len(got) != 3 {
		t.Fatalf("%d statements: %q", len(got), got)
	}
	if !strings.Contains(got[1], "SELECT 1; $body$") || !strings.Contains(got[2], "it''s; fine") {
		t.Fatalf("%q", got)
	}
}

func TestCompare(t *testing.T) {
	ms := []Migration{{Version: 1, Name: "a", Checksum: "x"}, {Version: 2, Name: "b", Checksum: "y"}}
	st := Compare(ms, []Applied{{1, "a", "x"}})
	if st.Current != 1 || len(st.Pending) != 1 || st.Err(false) != nil || !errors.Is(st.Err(true), ErrPending) {
		t.Fatalf("pending: %+v", st)
	}
	st = Compare(ms, []Applied{{1, "a", "CHANGED"}})
	if !errors.Is(st.Err(false), ErrDrift) || !errors.Is(st.Err(true), ErrDrift) {
		t.Fatal("drift not reported")
	}
	st = Compare(ms, []Applied{{1, "a", "x"}, {2, "b", "y"}, {3, "c", "z"}})
	if !errors.Is(st.Err(false), ErrAhead) || st.Err(true) != nil {
		t.Fatalf("ahead: up must refuse, check must allow: %v %v", st.Err(false), st.Err(true))
	}
}
