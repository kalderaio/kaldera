// Package settingsdoc keeps a service's operational settings as versioned JSON documents in its own database, one
// document per scope (a volcano, an observatory unit, an FDSN network). Every change is a new version with who,
// when and why; a rollback writes an old version again. Replicas see a change within seconds by polling a stamp
// that grows with every write.
package settingsdoc

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"sort"
	"sync"
	"time"
)

var (
	// ErrConflict means the scope changed since the version the caller started from.
	ErrConflict = errors.New("settings: changed by someone else; reload and try again")
	ErrNotFound = errors.New("settings: not found")
)

// Entry is one version of one scope's document. Doc is null when that version removed the scope.
type Entry struct {
	Scope     string          `json:"scope"`
	Version   int             `json:"version"`
	Doc       json.RawMessage `json:"doc"`
	UpdatedBy string          `json:"updated_by"`
	UpdatedAt time.Time       `json:"updated_at"`
	Note      string          `json:"note,omitempty"`
}

// Removed reports whether this version removed the scope.
func (e Entry) Removed() bool { return len(e.Doc) == 0 || bytes.Equal(e.Doc, []byte("null")) }

// Change is one scope's next document, written on top of version Prev (0 when the scope has none yet). A nil Doc
// removes the scope.
type Change struct {
	Scope string
	Prev  int
	Doc   json.RawMessage
}

// Backend stores the versions.
type Backend interface {
	// Current returns the latest version of every scope that is not removed, ordered by scope.
	Current(ctx context.Context) ([]Entry, error)
	// History returns a scope's versions, newest first.
	History(ctx context.Context, scope string) ([]Entry, error)
	// Apply writes every change in one transaction, or none when any Prev is not the scope's latest version.
	Apply(ctx context.Context, changes []Change, by, note string) ([]Entry, error)
	// Stamp changes whenever anything is written.
	Stamp(ctx context.Context) (int64, error)
}

// Store caches the current documents of a backend.
type Store struct {
	b Backend

	mu      sync.RWMutex
	stamp   int64
	current map[string]Entry
	loaded  bool
}

func New(b Backend) *Store { return &Store{b: b} }

// Refresh reloads the current documents when the backend's stamp moved, and reports whether they changed.
func (s *Store) Refresh(ctx context.Context) (bool, error) {
	st, err := s.b.Stamp(ctx)
	if err != nil {
		return false, err
	}
	s.mu.RLock()
	same := s.loaded && st == s.stamp
	s.mu.RUnlock()
	if same {
		return false, nil
	}
	cur, err := s.b.Current(ctx)
	if err != nil {
		return false, err
	}
	m := make(map[string]Entry, len(cur))
	for _, e := range cur {
		m[e.Scope] = e
	}
	s.mu.Lock()
	s.stamp, s.current, s.loaded = st, m, true
	s.mu.Unlock()
	return true, nil
}

// Current returns the cached documents by scope. Call Refresh (or Watch) to keep them fresh.
func (s *Store) Current() map[string]Entry {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make(map[string]Entry, len(s.current))
	for k, v := range s.current {
		out[k] = v
	}
	return out
}

// Get returns one scope's current document.
func (s *Store) Get(scope string) (Entry, bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	e, ok := s.current[scope]
	return e, ok
}

// Scopes lists the scopes with a current document, sorted.
func (s *Store) Scopes() []string {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make([]string, 0, len(s.current))
	for k := range s.current {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}

// Stamp is the backend stamp the cache was loaded at.
func (s *Store) Stamp() int64 {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.stamp
}

func (s *Store) History(ctx context.Context, scope string) ([]Entry, error) {
	return s.b.History(ctx, scope)
}

// Apply writes the changes and refreshes the cache.
func (s *Store) Apply(ctx context.Context, changes []Change, by, note string) ([]Entry, error) {
	if len(changes) == 0 {
		return nil, nil
	}
	out, err := s.b.Apply(ctx, changes, by, note)
	if err != nil {
		return nil, err
	}
	if _, err := s.Refresh(ctx); err != nil {
		slog.Warn("settings written but not reloaded", "err", err)
	}
	return out, nil
}

// Seed writes docs as the first versions when the backend holds no scope at all, so a fresh install comes up from
// the files in Git and an install that has settings keeps them. Replicas seeding together: one wins, the others
// find its versions.
func (s *Store) Seed(ctx context.Context, docs map[string]json.RawMessage, by string) (bool, error) {
	if _, err := s.Refresh(ctx); err != nil {
		return false, err
	}
	s.mu.RLock()
	empty := len(s.current) == 0
	s.mu.RUnlock()
	if !empty || len(docs) == 0 {
		return false, nil
	}
	changes := make([]Change, 0, len(docs))
	for scope, d := range docs {
		changes = append(changes, Change{Scope: scope, Doc: d})
	}
	sort.Slice(changes, func(i, j int) bool { return changes[i].Scope < changes[j].Scope })
	if _, err := s.Apply(ctx, changes, by, "seed"); err != nil {
		if errors.Is(err, ErrConflict) {
			_, err = s.Refresh(ctx)
			return false, err
		}
		return false, err
	}
	return true, nil
}

// Watch refreshes every interval and calls fn with the current documents after each change (and once at the
// start). Read errors keep the documents already loaded.
func (s *Store) Watch(ctx context.Context, every time.Duration, fn func(map[string]Entry)) {
	failing := false
	first := true
	var seen int64
	for {
		// A change written through this store has already been loaded by Apply, so compare with what fn last saw.
		_, err := s.Refresh(ctx)
		switch {
		case err != nil:
			if !failing && ctx.Err() == nil {
				slog.Warn("settings not read; keeping the ones loaded", "err", err)
			}
			failing = true
		default:
			failing = false
			if st := s.Stamp(); st != seen || first {
				first, seen = false, st
				if fn != nil {
					fn(s.Current())
				}
			}
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(every):
		}
	}
}

// Decode unmarshals a document strictly: unknown fields are refused, so a typo is not silently dropped.
func Decode(doc json.RawMessage, v any) error {
	d := json.NewDecoder(bytes.NewReader(doc))
	d.DisallowUnknownFields()
	return d.Decode(v)
}

// Canonical re-encodes a document so equal documents compare equal byte for byte.
func Canonical(doc json.RawMessage) (json.RawMessage, error) {
	var v any
	if err := json.Unmarshal(doc, &v); err != nil {
		return nil, err
	}
	return json.Marshal(v)
}

// SeedFile writes an export file's scopes as the first versions when the store holds none (see Seed). Each scope is
// validated as a change would be. A missing file seeds nothing.
func (s *Store) SeedFile(ctx context.Context, path, kind string, validate func(string, json.RawMessage) (json.RawMessage, error)) (bool, error) {
	b, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		_, err = s.Refresh(ctx)
		return false, err
	}
	if err != nil {
		return false, err
	}
	var ex Export
	if err := json.Unmarshal(b, &ex); err != nil {
		return false, fmt.Errorf("%s: %w", path, err)
	}
	if ex.Kind != kind {
		return false, fmt.Errorf("%s holds %q, not %q", path, ex.Kind, kind)
	}
	docs := make(map[string]json.RawMessage, len(ex.Scopes))
	for scope, d := range ex.Scopes {
		if validate != nil {
			if d, err = validate(scope, d); err != nil {
				return false, fmt.Errorf("%s: %w", path, err)
			}
		}
		if docs[scope], err = Canonical(d); err != nil {
			return false, err
		}
	}
	return s.Seed(ctx, docs, "seed")
}
