// Package migrate applies versioned schema migrations safely.
//
// Migrations are SQL files embedded in the service binary, named NNNN_name.sql, numbered from 0001 without gaps.
// Each applied migration is recorded with its checksum. The rules:
//
//   - Forward only. There are no down migrations: a mistake is fixed by a new migration.
//   - An applied migration is never edited. If its checksum changes, every run refuses to start (ErrDrift).
//   - One migration runs at a time. Postgres takes an advisory lock; concurrent replicas wait or give up.
//   - Each Postgres migration runs in one transaction with a lock timeout and a statement timeout, so a migration
//     cannot hold locks that stall live traffic. A failure rolls the whole migration back.
//   - A migration that cannot run in a transaction (CREATE INDEX CONCURRENTLY) says so with the
//     "-- migrate:no-transaction" directive. Its statements must be idempotent, because a crash can leave it half
//     applied, and it is re-run from the start.
//   - Schema changes follow expand and contract: a release may only add things the previous release ignores.
//     Lint refuses destructive or blocking statements unless the file says "-- migrate:allow <rule>".
//   - A database that is ahead of the binary (a newer release migrated it) is allowed by Check, so an older
//     replica keeps running during a rolling deploy. Up refuses to run from an older binary.
package migrate

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io/fs"
	"path"
	"regexp"
	"sort"
	"strconv"
	"strings"
)

// Migration is one versioned SQL file.
type Migration struct {
	Version  int
	Name     string
	SQL      string
	Checksum string
	NoTx     bool
	Allow    map[string]bool // lint rules this file explicitly allows
}

// Errors.
var (
	ErrDrift   = errors.New("migrate: an applied migration was changed")
	ErrAhead   = errors.New("migrate: the database has migrations this binary does not know")
	ErrPending = errors.New("migrate: the database is missing migrations this binary needs")
	ErrLocked  = errors.New("migrate: another process holds the migration lock")
	ErrLayout  = errors.New("migrate: migration files are not laid out correctly")
	ErrLint    = errors.New("migrate: unsafe migration")
)

var fileRe = regexp.MustCompile(`^(\d{4})_([a-z0-9_]+)\.sql$`)

// Load reads every migration in dir of fsys and checks numbering and lint.
func Load(fsys fs.FS, dir string) ([]Migration, error) {
	entries, err := fs.ReadDir(fsys, dir)
	if err != nil {
		return nil, err
	}
	var out []Migration
	for _, e := range entries {
		if e.IsDir() || !strings.HasSuffix(e.Name(), ".sql") {
			continue
		}
		m := fileRe.FindStringSubmatch(e.Name())
		if m == nil {
			return nil, fmt.Errorf("%w: %s is not named NNNN_name.sql", ErrLayout, e.Name())
		}
		raw, err := fs.ReadFile(fsys, path.Join(dir, e.Name()))
		if err != nil {
			return nil, err
		}
		v, _ := strconv.Atoi(m[1])
		mig, err := parse(v, m[2], string(raw))
		if err != nil {
			return nil, fmt.Errorf("%s: %w", e.Name(), err)
		}
		out = append(out, mig)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Version < out[j].Version })
	for i, m := range out {
		if m.Version != i+1 {
			return nil, fmt.Errorf("%w: expected version %04d, found %04d_%s", ErrLayout, i+1, m.Version, m.Name)
		}
	}
	if len(out) == 0 {
		return nil, fmt.Errorf("%w: no migrations in %s", ErrLayout, dir)
	}
	return out, nil
}

func parse(version int, name, raw string) (Migration, error) {
	text := strings.ReplaceAll(raw, "\r\n", "\n")
	sum := sha256.Sum256([]byte(text))
	m := Migration{Version: version, Name: name, SQL: text, Checksum: hex.EncodeToString(sum[:]), Allow: map[string]bool{}}
	for _, line := range strings.Split(text, "\n") {
		line = strings.TrimSpace(line)
		d, ok := strings.CutPrefix(line, "-- migrate:")
		if !ok {
			continue
		}
		switch {
		case d == "no-transaction":
			m.NoTx = true
		case strings.HasPrefix(d, "allow "):
			for _, r := range strings.Split(strings.TrimPrefix(d, "allow "), ",") {
				r = strings.TrimSpace(r)
				if _, known := rules[r]; !known {
					return m, fmt.Errorf("%w: unknown lint rule %q", ErrLayout, r)
				}
				m.Allow[r] = true
			}
		default:
			return m, fmt.Errorf("%w: unknown directive %q", ErrLayout, line)
		}
	}
	if strings.TrimSpace(stripComments(text)) == "" {
		return m, fmt.Errorf("%w: migration has no statements", ErrLayout)
	}
	return m, nil
}

// Dialect selects lint rules.
type Dialect int

const (
	Postgres Dialect = iota
	ClickHouse
)

type rule struct {
	re      *regexp.Regexp
	dialect []Dialect
	why     string
	// onlyTx and onlyNoTx restrict a rule to transactional or to no-transaction migrations.
	onlyTx, onlyNoTx bool
}

var rules = map[string]rule{
	"destructive": {re: regexp.MustCompile(`(?im)\bDROP\s+(TABLE|COLUMN|SCHEMA|DATABASE|VIEW|INDEX)\b|(^|;|\bBEGIN|\bTHEN|\bELSE)\s*TRUNCATE\b`),
		dialect: []Dialect{Postgres, ClickHouse}, why: "drops or truncates data; do it in a later release, after no code reads it"},
	"rename": {re: regexp.MustCompile(`(?i)\bRENAME\b`),
		dialect: []Dialect{Postgres, ClickHouse}, why: "breaks the previous release, which still uses the old name; add the new name, copy, then drop later"},
	"rewrite": {re: regexp.MustCompile(`(?i)\bALTER\s+COLUMN\s+\S+\s+(SET\s+DATA\s+)?TYPE\b`),
		dialect: []Dialect{Postgres}, why: "rewrites the table under an exclusive lock"},
	"not-null-without-default": {re: regexp.MustCompile(`(?i)\bADD\s+COLUMN\b[^;,]*`),
		dialect: []Dialect{Postgres}, why: "fails on a non-empty table unless the column has a DEFAULT"},
	"blocking-index": {re: regexp.MustCompile(`(?i)\bCREATE\s+(UNIQUE\s+)?INDEX\s+(IF\s+NOT\s+EXISTS\s+)?[a-z_]`),
		dialect: []Dialect{Postgres}, why: "blocks writes while it builds; use CREATE INDEX CONCURRENTLY in a no-transaction migration", onlyTx: true},
	"concurrently-in-transaction": {re: regexp.MustCompile(`(?i)\bCONCURRENTLY\b`),
		dialect: []Dialect{Postgres}, why: "CONCURRENTLY cannot run inside a transaction; add -- migrate:no-transaction", onlyTx: true},
	"non-idempotent": {re: regexp.MustCompile(`(?i)\b(CREATE|ADD\s+COLUMN)\b`), // refined by nonIdempotent
		dialect: []Dialect{ClickHouse, Postgres}, why: "must use IF NOT EXISTS, because this migration can be re-run after a partial failure", onlyNoTx: true},
}

// Lint returns the unsafe statements in a migration that its directives do not allow.
func Lint(m Migration, d Dialect) error {
	body := stripComments(m.SQL)
	noTx := m.NoTx || d == ClickHouse // ClickHouse has no transactions: every migration can be partly applied
	var problems []string
	names := make([]string, 0, len(rules))
	for n := range rules {
		names = append(names, n)
	}
	sort.Strings(names)
	for _, name := range names {
		r := rules[name]
		if m.Allow[name] || !hasDialect(r.dialect, d) || (r.onlyTx && noTx) || (r.onlyNoTx && !noTx) {
			continue
		}
		if name == "non-idempotent" {
			for _, stmt := range nonIdempotent(body) {
				problems = append(problems, fmt.Sprintf("%s: %s (%q)", name, r.why, stmt))
			}
			continue
		}
		if name == "not-null-without-default" {
			for _, s := range r.re.FindAllString(body, -1) {
				if notNullRe.MatchString(s) && !defaultRe.MatchString(s) {
					problems = append(problems, fmt.Sprintf("%s: %s (%q)", name, r.why, strings.TrimSpace(s)))
				}
			}
			continue
		}
		if loc := r.re.FindString(body); loc != "" {
			problems = append(problems, fmt.Sprintf("%s: %s (%q)", name, r.why, strings.TrimSpace(loc)))
		}
	}
	if len(problems) > 0 {
		return fmt.Errorf("%w %04d_%s:\n  %s\n  (if this is intended, add \"-- migrate:allow <rule>\" and explain why in the file)",
			ErrLint, m.Version, m.Name, strings.Join(problems, "\n  "))
	}
	return nil
}

var (
	spaceRe       = regexp.MustCompile(`\s+`)
	createRe      = regexp.MustCompile(`^CREATE (UNIQUE )?(TABLE|INDEX|VIEW|MATERIALIZED VIEW) `)
	addColumnRe   = regexp.MustCompile(`\bADD COLUMN `)
	addColumnIfRe = regexp.MustCompile(`\bADD COLUMN IF NOT EXISTS `)
)

// nonIdempotent returns the statements that create something without IF NOT EXISTS.
func nonIdempotent(body string) []string {
	var out []string
	for _, stmt := range SplitStatements(body) {
		n := spaceRe.ReplaceAllString(strings.ToUpper(strings.TrimSpace(stmt)), " ") + " "
		n = strings.Replace(n, " CONCURRENTLY ", " ", 1)
		if loc := createRe.FindStringIndex(n); loc != nil && !strings.HasPrefix(n[loc[1]:], "IF NOT EXISTS ") {
			out = append(out, strings.TrimSpace(stmt))
			continue
		}
		if len(addColumnRe.FindAllStringIndex(n, -1)) != len(addColumnIfRe.FindAllStringIndex(n, -1)) {
			out = append(out, strings.TrimSpace(stmt))
		}
	}
	return out
}

func hasDialect(ds []Dialect, d Dialect) bool {
	for _, x := range ds {
		if x == d {
			return true
		}
	}
	return false
}

// Applied is one row of the migrations table.
type Applied struct {
	Version  int
	Name     string
	Checksum string
}

// Status compares the files with what the database has applied.
type Status struct {
	Current int         // highest applied version
	Pending []Migration // in files, not applied
	Ahead   []Applied   // applied, not in files
	Drift   []string    // applied with a different checksum
}

func Compare(files []Migration, applied []Applied) Status {
	var st Status
	byVersion := map[int]Migration{}
	for _, m := range files {
		byVersion[m.Version] = m
	}
	done := map[int]bool{}
	for _, a := range applied {
		done[a.Version] = true
		if a.Version > st.Current {
			st.Current = a.Version
		}
		m, ok := byVersion[a.Version]
		if !ok {
			st.Ahead = append(st.Ahead, a)
			continue
		}
		if m.Checksum != a.Checksum {
			st.Drift = append(st.Drift, fmt.Sprintf("%04d_%s", m.Version, m.Name))
		}
	}
	for _, m := range files {
		if !done[m.Version] {
			st.Pending = append(st.Pending, m)
		}
	}
	return st
}

// Err turns a Status into the error to act on. Drift is always an error. In check mode (a service starting
// without migrating) pending migrations are an error; in up mode a database ahead of the binary is.
func (st Status) Err(check bool) error {
	if len(st.Drift) > 0 {
		return fmt.Errorf("%w: %s", ErrDrift, strings.Join(st.Drift, ", "))
	}
	if check && len(st.Pending) > 0 {
		return fmt.Errorf("%w: %d pending, first %04d_%s", ErrPending, len(st.Pending), st.Pending[0].Version, st.Pending[0].Name)
	}
	if !check && len(st.Ahead) > 0 {
		return fmt.Errorf("%w: database is at %04d", ErrAhead, st.Current)
	}
	return nil
}

// SplitStatements splits SQL into statements at semicolons outside quotes, comments and dollar-quoted bodies.
func SplitStatements(sql string) []string {
	var out []string
	var cur strings.Builder
	flush := func() {
		if s := strings.TrimSpace(cur.String()); s != "" && strings.TrimSpace(stripComments(s)) != "" {
			out = append(out, s)
		}
		cur.Reset()
	}
	for i := 0; i < len(sql); i++ {
		c := sql[i]
		switch {
		case c == '-' && i+1 < len(sql) && sql[i+1] == '-':
			j := strings.IndexByte(sql[i:], '\n')
			if j < 0 {
				j = len(sql) - i
			}
			cur.WriteString(sql[i : i+j])
			i += j - 1
		case c == '/' && i+1 < len(sql) && sql[i+1] == '*':
			j := strings.Index(sql[i+2:], "*/")
			end := len(sql)
			if j >= 0 {
				end = i + 2 + j + 2
			}
			cur.WriteString(sql[i:end])
			i = end - 1
		case c == '\'' || c == '"' || c == '`':
			j := i + 1
			for j < len(sql) {
				if sql[j] == c {
					if j+1 < len(sql) && sql[j+1] == c { // doubled quote
						j += 2
						continue
					}
					break
				}
				if sql[j] == '\\' && c != '"' {
					j++
				}
				j++
			}
			end := min(j+1, len(sql))
			cur.WriteString(sql[i:end])
			i = end - 1
		case c == '$':
			if tag := dollarTag(sql[i:]); tag != "" {
				j := strings.Index(sql[i+len(tag):], tag)
				end := len(sql)
				if j >= 0 {
					end = i + len(tag) + j + len(tag)
				}
				cur.WriteString(sql[i:end])
				i = end - 1
				continue
			}
			cur.WriteByte(c)
		case c == ';':
			flush()
		default:
			cur.WriteByte(c)
		}
	}
	flush()
	return out
}

var (
	notNullRe = regexp.MustCompile(`(?i)\bNOT\s+NULL\b`)
	defaultRe = regexp.MustCompile(`(?i)\bDEFAULT\b`)
)

var dollarRe = regexp.MustCompile(`^\$[A-Za-z_]*\$`)

func dollarTag(s string) string { return dollarRe.FindString(s) }

var lineComment = regexp.MustCompile(`--[^\n]*`)
var blockComment = regexp.MustCompile(`(?s)/\*.*?\*/`)

func stripComments(s string) string {
	return lineComment.ReplaceAllString(blockComment.ReplaceAllString(s, ""), "")
}
