package access

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"sort"
	"sync"
	"time"

	"github.com/openkaldera/kaldera/shared/durable"
)

var ErrNotFound = errors.New("no such grant")

// Grant is the record of one certificate. Neither the key nor the certificate is stored: the fingerprint and serial
// identify them.
type Grant struct {
	ID          string     `json:"id"`
	Subject     string     `json:"subject"`
	Target      string     `json:"target"`
	Reason      string     `json:"reason"`
	Fingerprint string     `json:"fingerprint"`
	Serial      string     `json:"serial"` // 16 hex digits, as OpenBao reports it
	KeyID       string     `json:"key_id"`
	Principal   string     `json:"principal"`
	IssuedAt    time.Time  `json:"issued_at"`
	ExpiresAt   time.Time  `json:"expires_at"`
	RevokedAt   *time.Time `json:"revoked_at"`
	RevokedBy   string     `json:"revoked_by,omitempty"`
}

func (g Grant) Active(now time.Time) bool { return g.RevokedAt == nil && now.Before(g.ExpiresAt) }

// Filter selects grants. Active nil means any; Since keeps grants issued at or after it or still unexpired then.
type Filter struct {
	Active  *bool
	Subject string
	Target  string
	Since   time.Time
	Limit   int
}

func (f Filter) match(g Grant, now time.Time) bool {
	return (f.Active == nil || *f.Active == g.Active(now)) &&
		(f.Subject == "" || f.Subject == g.Subject) &&
		(f.Target == "" || f.Target == g.Target) &&
		(f.Since.IsZero() || !g.IssuedAt.Before(f.Since) || g.ExpiresAt.After(f.Since))
}

type Store interface {
	Create(ctx context.Context, g Grant) error
	Get(ctx context.Context, id string) (Grant, error)
	List(ctx context.Context, f Filter, now time.Time) ([]Grant, error)
	// Revoke records the revocation once; revoking again returns the grant unchanged.
	Revoke(ctx context.Context, id, by string, at time.Time) (Grant, error)
	Revoked(ctx context.Context, expiringAfter time.Time) ([]Grant, error)
}

// FileStore is for development (one replica).
type FileStore struct {
	Path string
	mu   sync.Mutex
}

func (s *FileStore) load() (map[string]Grant, error) {
	m := map[string]Grant{}
	if err := durable.ReadJSON(s.Path, &m); err != nil && !errors.Is(err, os.ErrNotExist) {
		return nil, err
	}
	return m, nil
}

func (s *FileStore) write(m map[string]Grant) error {
	if err := os.MkdirAll(filepath.Dir(s.Path), 0o700); err != nil {
		return err
	}
	if err := durable.WriteJSON(s.Path, m); err != nil {
		return err
	}
	return os.Chmod(s.Path, 0o600)
}

func (s *FileStore) Create(_ context.Context, g Grant) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	m, err := s.load()
	if err != nil {
		return err
	}
	if _, dup := m[g.ID]; dup {
		return errors.New("access: grant id already used")
	}
	m[g.ID] = g
	return s.write(m)
}

func (s *FileStore) Get(_ context.Context, id string) (Grant, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	m, err := s.load()
	if err != nil {
		return Grant{}, err
	}
	g, ok := m[id]
	if !ok {
		return Grant{}, ErrNotFound
	}
	return g, nil
}

func (s *FileStore) List(_ context.Context, f Filter, now time.Time) ([]Grant, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	m, err := s.load()
	if err != nil {
		return nil, err
	}
	out := []Grant{}
	for _, g := range m {
		if f.match(g, now) {
			out = append(out, g)
		}
	}
	sort.Slice(out, func(i, j int) bool {
		if !out[i].IssuedAt.Equal(out[j].IssuedAt) {
			return out[i].IssuedAt.After(out[j].IssuedAt)
		}
		return out[i].ID > out[j].ID
	})
	if f.Limit > 0 && len(out) > f.Limit {
		out = out[:f.Limit]
	}
	return out, nil
}

func (s *FileStore) Revoke(_ context.Context, id, by string, at time.Time) (Grant, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	m, err := s.load()
	if err != nil {
		return Grant{}, err
	}
	g, ok := m[id]
	if !ok {
		return Grant{}, ErrNotFound
	}
	if g.RevokedAt != nil {
		return g, nil
	}
	at = at.UTC()
	g.RevokedAt, g.RevokedBy = &at, by
	m[id] = g
	return g, s.write(m)
}

func (s *FileStore) Revoked(_ context.Context, after time.Time) ([]Grant, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	m, err := s.load()
	if err != nil {
		return nil, err
	}
	var out []Grant
	for _, g := range m {
		if g.RevokedAt != nil && g.ExpiresAt.After(after) {
			out = append(out, g)
		}
	}
	return out, nil
}
