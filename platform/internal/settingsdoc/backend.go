package settingsdoc

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"regexp"
	"sort"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/openkaldera/kaldera/shared/durable"
)

// PG keeps the versions in a table of the service's own database, created by the service's migrations:
//
//	CREATE TABLE <table> (
//	    seq        BIGSERIAL PRIMARY KEY,
//	    scope      TEXT NOT NULL,
//	    version    INTEGER NOT NULL,
//	    doc        JSONB,
//	    updated_by TEXT NOT NULL,
//	    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
//	    note       TEXT NOT NULL DEFAULT '',
//	    UNIQUE (scope, version)
//	);
type PG struct {
	Pool  *pgxpool.Pool
	Table string
}

var tableRe = regexp.MustCompile(`^[a-z_][a-z0-9_]{0,62}$`)

func NewPG(pool *pgxpool.Pool, table string) (*PG, error) {
	if !tableRe.MatchString(table) {
		return nil, fmt.Errorf("settings: invalid table name %q", table)
	}
	return &PG{Pool: pool, Table: table}, nil
}

func scanEntries(rows pgx.Rows) ([]Entry, error) {
	return pgx.CollectRows(rows, func(r pgx.CollectableRow) (Entry, error) {
		var e Entry
		var doc []byte
		if err := r.Scan(&e.Scope, &e.Version, &doc, &e.UpdatedBy, &e.UpdatedAt, &e.Note); err != nil {
			return e, err
		}
		if doc != nil {
			var buf bytes.Buffer
			if err := json.Compact(&buf, doc); err != nil {
				return e, err
			}
			e.Doc = buf.Bytes()
		}
		return e, nil
	})
}

func (p *PG) Current(ctx context.Context) ([]Entry, error) {
	rows, err := p.Pool.Query(ctx, `SELECT scope, version, doc, updated_by, updated_at, note FROM (
		SELECT DISTINCT ON (scope) scope, version, doc, updated_by, updated_at, note FROM `+p.Table+`
		ORDER BY scope, version DESC) latest WHERE doc IS NOT NULL ORDER BY scope`)
	if err != nil {
		return nil, err
	}
	return scanEntries(rows)
}

func (p *PG) History(ctx context.Context, scope string) ([]Entry, error) {
	rows, err := p.Pool.Query(ctx, `SELECT scope, version, doc, updated_by, updated_at, note FROM `+p.Table+`
		WHERE scope = $1 ORDER BY version DESC LIMIT 200`, scope)
	if err != nil {
		return nil, err
	}
	return scanEntries(rows)
}

func (p *PG) Apply(ctx context.Context, changes []Change, by, note string) ([]Entry, error) {
	tx, err := p.Pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)
	// One writer at a time per table, from every replica.
	if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, p.Table); err != nil {
		return nil, err
	}
	out := make([]Entry, 0, len(changes))
	for _, c := range changes {
		var latest int
		var removed bool
		if err := tx.QueryRow(ctx, `SELECT COALESCE(MAX(version), 0), COALESCE(bool_or(doc IS NULL AND version = (SELECT MAX(version)
			FROM `+p.Table+` WHERE scope = $1)), false) FROM `+p.Table+` WHERE scope = $1`, c.Scope).Scan(&latest, &removed); err != nil {
			return nil, err
		}
		if !prevMatches(latest, removed, c.Prev) {
			return nil, fmt.Errorf("%w (%s is at version %d)", ErrConflict, c.Scope, latest)
		}
		var doc any
		if c.Doc != nil {
			doc = []byte(c.Doc)
		}
		e := Entry{Scope: c.Scope, Version: latest + 1, Doc: c.Doc, UpdatedBy: by, Note: note}
		if err := tx.QueryRow(ctx, `INSERT INTO `+p.Table+` (scope, version, doc, updated_by, note)
			VALUES ($1, $2, $3, $4, $5) RETURNING updated_at`, e.Scope, e.Version, doc, by, note).Scan(&e.UpdatedAt); err != nil {
			return nil, err
		}
		out = append(out, e)
	}
	return out, tx.Commit(ctx)
}

func (p *PG) Stamp(ctx context.Context) (int64, error) {
	var s int64
	err := p.Pool.QueryRow(ctx, `SELECT COALESCE(MAX(seq), 0) FROM `+p.Table).Scan(&s)
	return s, err
}

// File keeps the versions in a JSON file (Path empty: in memory), for one process: development and tests.
type File struct {
	Path string
	Now  func() time.Time

	mu      sync.Mutex
	loaded  bool
	entries []Entry
}

func (f *File) load() error {
	if f.loaded {
		return nil
	}
	f.loaded = true
	if f.Path == "" {
		return nil
	}
	b, err := os.ReadFile(f.Path)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	return json.Unmarshal(b, &f.entries)
}

func (f *File) latest(scope string) (Entry, bool) {
	var best Entry
	found := false
	for _, e := range f.entries {
		if e.Scope == scope && (!found || e.Version > best.Version) {
			best, found = e, true
		}
	}
	return best, found
}

func (f *File) Current(context.Context) ([]Entry, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if err := f.load(); err != nil {
		return nil, err
	}
	scopes := map[string]bool{}
	for _, e := range f.entries {
		scopes[e.Scope] = true
	}
	var out []Entry
	for s := range scopes {
		if e, _ := f.latest(s); !e.Removed() {
			out = append(out, e)
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Scope < out[j].Scope })
	return out, nil
}

func (f *File) History(_ context.Context, scope string) ([]Entry, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if err := f.load(); err != nil {
		return nil, err
	}
	var out []Entry
	for _, e := range f.entries {
		if e.Scope == scope {
			out = append(out, e)
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Version > out[j].Version })
	return out, nil
}

func (f *File) Apply(_ context.Context, changes []Change, by, note string) ([]Entry, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if err := f.load(); err != nil {
		return nil, err
	}
	now := time.Now
	if f.Now != nil {
		now = f.Now
	}
	next := append([]Entry(nil), f.entries...)
	out := make([]Entry, 0, len(changes))
	for _, c := range changes {
		latest, removed := 0, false
		for _, e := range next {
			if e.Scope == c.Scope && e.Version > latest {
				latest, removed = e.Version, e.Removed()
			}
		}
		if !prevMatches(latest, removed, c.Prev) {
			return nil, fmt.Errorf("%w (%s is at version %d)", ErrConflict, c.Scope, latest)
		}
		e := Entry{Scope: c.Scope, Version: latest + 1, Doc: c.Doc, UpdatedBy: by, UpdatedAt: now().UTC(), Note: note}
		next = append(next, e)
		out = append(out, e)
	}
	if f.Path != "" {
		if err := durable.WriteJSON(f.Path, next); err != nil {
			return nil, err
		}
	}
	f.entries = next
	return out, nil
}

func (f *File) Stamp(context.Context) (int64, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if err := f.load(); err != nil {
		return 0, err
	}
	return int64(len(f.entries)), nil
}

// prevMatches reports whether a change made from version prev may follow latest. A removed scope has no current
// document, so a change starting from nothing (0) may also recreate it.
func prevMatches(latest int, removed bool, prev int) bool {
	return prev == latest || (removed && prev == 0)
}
