package live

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

type Store interface {
	List(ctx context.Context) ([]Feed, error)
	Get(ctx context.Context, id string) (Feed, error)
	Put(ctx context.Context, f Feed) error
	Delete(ctx context.Context, id string) error
	// Settings returns DefaultSettings until some are saved.
	Settings(ctx context.Context) (Settings, error)
	PutSettings(ctx context.Context, st Settings) error
	// AddSession keeps a session and drops those older than SessionKeep.
	AddSession(ctx context.Context, s Session) error
	Sessions(ctx context.Context, since time.Time) ([]Session, error)
}

// FileStore is for development (one replica). Settings and sessions are kept beside Path.
type FileStore struct {
	Path string
	mu   sync.Mutex
}

// maxFileSessions bounds the development file.
const maxFileSessions = 20_000

func (s *FileStore) sibling(name string) string { return filepath.Join(filepath.Dir(s.Path), name) }

func (s *FileStore) Settings(context.Context) (Settings, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	st := DefaultSettings()
	if err := durable.ReadJSON(s.sibling("settings.json"), &st); err != nil && !errors.Is(err, os.ErrNotExist) {
		return Settings{}, err
	}
	return st, nil
}

func (s *FileStore) PutSettings(_ context.Context, st Settings) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := os.MkdirAll(filepath.Dir(s.Path), 0o700); err != nil {
		return err
	}
	return durable.WriteJSON(s.sibling("settings.json"), st)
}

func (s *FileStore) loadSessions() ([]Session, error) {
	var out []Session
	if err := durable.ReadJSON(s.sibling("sessions.json"), &out); err != nil && !errors.Is(err, os.ErrNotExist) {
		return nil, err
	}
	return out, nil
}

func (s *FileStore) AddSession(_ context.Context, x Session) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	all, err := s.loadSessions()
	if err != nil {
		return err
	}
	cut := x.At.Add(-SessionKeep)
	kept := all[:0]
	for _, o := range all {
		if o.At.After(cut) {
			kept = append(kept, o)
		}
	}
	kept = append(kept, x)
	if len(kept) > maxFileSessions {
		kept = kept[len(kept)-maxFileSessions:]
	}
	if err := os.MkdirAll(filepath.Dir(s.Path), 0o700); err != nil {
		return err
	}
	return durable.WriteJSON(s.sibling("sessions.json"), kept)
}

func (s *FileStore) Sessions(_ context.Context, since time.Time) ([]Session, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	all, err := s.loadSessions()
	if err != nil {
		return nil, err
	}
	out := []Session{}
	for _, x := range all {
		if !x.At.Before(since) {
			out = append(out, x)
		}
	}
	return out, nil
}

type fileFeed struct {
	Feed
	Sealed []byte `json:"password_sealed,omitempty"`
}

func (s *FileStore) load() (map[string]fileFeed, error) {
	m := map[string]fileFeed{}
	if err := durable.ReadJSON(s.Path, &m); err != nil && !errors.Is(err, os.ErrNotExist) {
		return nil, err
	}
	return m, nil
}

// write keeps the file owner-only: it holds sealed passwords.
func (s *FileStore) write(m map[string]fileFeed) error {
	if err := os.MkdirAll(filepath.Dir(s.Path), 0o700); err != nil {
		return err
	}
	if err := durable.WriteJSON(s.Path, m); err != nil {
		return err
	}
	return os.Chmod(s.Path, 0o600)
}

func (s *FileStore) List(context.Context) ([]Feed, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	m, err := s.load()
	if err != nil {
		return nil, err
	}
	out := make([]Feed, 0, len(m))
	for _, f := range m {
		f.Feed.Password = f.Sealed
		out = append(out, f.Feed)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].ID < out[j].ID })
	return out, nil
}

func (s *FileStore) Get(ctx context.Context, id string) (Feed, error) {
	all, err := s.List(ctx)
	if err != nil {
		return Feed{}, err
	}
	for _, f := range all {
		if f.ID == id {
			return f, nil
		}
	}
	return Feed{}, ErrNotFound
}

func (s *FileStore) Put(_ context.Context, f Feed) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	m, err := s.load()
	if err != nil {
		return err
	}
	m[f.ID] = fileFeed{Feed: f, Sealed: f.Password}
	return s.write(m)
}

func (s *FileStore) Delete(_ context.Context, id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	m, err := s.load()
	if err != nil {
		return err
	}
	if _, ok := m[id]; !ok {
		return ErrNotFound
	}
	delete(m, id)
	return s.write(m)
}
