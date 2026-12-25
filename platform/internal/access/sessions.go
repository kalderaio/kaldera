package access

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"sync"
	"time"

	"github.com/openkaldera/kaldera/shared/durable"
)

var (
	ErrSessionOver   = errors.New("the session has ended or expired")
	ErrActiveSession = errors.New("the station already has an active session")
)

// Session is one station's remote access window. Its certificate is recorded as the grant GrantID.
type Session struct {
	ID         string     `json:"id"`
	Station    string     `json:"station"`
	GrantID    string     `json:"grant_id"`
	Subject    string     `json:"subject"`
	Reason     string     `json:"reason"`
	Hostname   string     `json:"hostname"`
	CreatedAt  time.Time  `json:"created_at"`
	Until      time.Time  `json:"until"`
	EndedAt    *time.Time `json:"ended_at"`
	EndedBy    string     `json:"ended_by,omitempty"`
	Joins      int        `json:"joins"`
	LastJoinAt *time.Time `json:"last_join_at"`
	// JoinKeyIDs are Headscale's IDs of the keys minted for the session (not the keys).
	JoinKeyIDs []string `json:"join_key_ids"`
	// CleanedAt is when the desired state was cleared and the session's nodes removed, after it ended or expired.
	CleanedAt *time.Time `json:"cleaned_at"`
	State     string     `json:"state"`
}

const (
	SessionActive  = "active"
	SessionEnded   = "ended"
	SessionExpired = "expired"
)

func (s Session) Active(now time.Time) bool { return s.EndedAt == nil && now.Before(s.Until) }

func (s Session) withState(now time.Time) Session {
	switch {
	case s.EndedAt != nil:
		s.State = SessionEnded
	case !now.Before(s.Until):
		s.State = SessionExpired
	default:
		s.State = SessionActive
	}
	if s.JoinKeyIDs == nil {
		s.JoinKeyIDs = []string{}
	}
	return s
}

type SessionFilter struct {
	Station string
	Active  *bool
	Limit   int
}

func (f SessionFilter) match(s Session, now time.Time) bool {
	return (f.Station == "" || f.Station == s.Station) && (f.Active == nil || *f.Active == s.Active(now))
}

type SessionStore interface {
	// CreateSession refuses with ErrActiveSession while the station has an active session at now.
	CreateSession(ctx context.Context, s Session, now time.Time) error
	GetSession(ctx context.Context, id string) (Session, error)
	ListSessions(ctx context.Context, f SessionFilter, now time.Time) ([]Session, error)
	// AddJoinKey records a minted key and the join; ErrSessionOver when the session is no longer active at.
	AddJoinKey(ctx context.Context, id, keyID string, at time.Time) (Session, error)
	// EndSession records the end once; ending again returns the session unchanged.
	EndSession(ctx context.Context, id, by string, at time.Time) (Session, error)
	MarkCleaned(ctx context.Context, id string, at time.Time) error
	// Uncleaned are the sessions that ended or expired by now and are not cleaned up yet.
	Uncleaned(ctx context.Context, now time.Time) ([]Session, error)
}

// FileSessionStore is for development (one replica).
type FileSessionStore struct {
	Path string
	mu   sync.Mutex
}

func (s *FileSessionStore) load() (map[string]Session, error) {
	m := map[string]Session{}
	if err := durable.ReadJSON(s.Path, &m); err != nil && !errors.Is(err, os.ErrNotExist) {
		return nil, err
	}
	return m, nil
}

func (s *FileSessionStore) write(m map[string]Session) error {
	if err := os.MkdirAll(filepath.Dir(s.Path), 0o700); err != nil {
		return err
	}
	if err := durable.WriteJSON(s.Path, m); err != nil {
		return err
	}
	return os.Chmod(s.Path, 0o600)
}

// update applies fn to one session under the lock and writes the result.
func (s *FileSessionStore) update(id string, fn func(*Session) error) (Session, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	m, err := s.load()
	if err != nil {
		return Session{}, err
	}
	ss, ok := m[id]
	if !ok {
		return Session{}, ErrNotFound
	}
	if err := fn(&ss); err != nil {
		return ss, err
	}
	m[id] = ss
	return ss, s.write(m)
}

func (s *FileSessionStore) CreateSession(_ context.Context, ss Session, now time.Time) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	m, err := s.load()
	if err != nil {
		return err
	}
	if _, dup := m[ss.ID]; dup {
		return errors.New("access: session id already used")
	}
	for _, o := range m {
		if o.Station == ss.Station && o.Active(now) {
			return ErrActiveSession
		}
	}
	m[ss.ID] = ss
	return s.write(m)
}

func (s *FileSessionStore) GetSession(_ context.Context, id string) (Session, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	m, err := s.load()
	if err != nil {
		return Session{}, err
	}
	ss, ok := m[id]
	if !ok {
		return Session{}, ErrNotFound
	}
	return ss, nil
}

func (s *FileSessionStore) ListSessions(_ context.Context, f SessionFilter, now time.Time) ([]Session, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	m, err := s.load()
	if err != nil {
		return nil, err
	}
	out := []Session{}
	for _, ss := range m {
		if f.match(ss, now) {
			out = append(out, ss)
		}
	}
	sort.Slice(out, func(i, j int) bool {
		if !out[i].CreatedAt.Equal(out[j].CreatedAt) {
			return out[i].CreatedAt.After(out[j].CreatedAt)
		}
		return out[i].ID > out[j].ID
	})
	if f.Limit > 0 && len(out) > f.Limit {
		out = out[:f.Limit]
	}
	return out, nil
}

func (s *FileSessionStore) AddJoinKey(_ context.Context, id, keyID string, at time.Time) (Session, error) {
	return s.update(id, func(ss *Session) error {
		if !ss.Active(at) {
			return ErrSessionOver
		}
		at := at.UTC()
		ss.JoinKeyIDs = append(slices.Clone(ss.JoinKeyIDs), keyID)
		ss.Joins++
		ss.LastJoinAt = &at
		return nil
	})
}

func (s *FileSessionStore) EndSession(_ context.Context, id, by string, at time.Time) (Session, error) {
	return s.update(id, func(ss *Session) error {
		if ss.EndedAt == nil {
			at := at.UTC()
			ss.EndedAt, ss.EndedBy = &at, by
		}
		return nil
	})
}

func (s *FileSessionStore) MarkCleaned(_ context.Context, id string, at time.Time) error {
	_, err := s.update(id, func(ss *Session) error {
		at := at.UTC()
		ss.CleanedAt = &at
		return nil
	})
	return err
}

func (s *FileSessionStore) Uncleaned(_ context.Context, now time.Time) ([]Session, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	m, err := s.load()
	if err != nil {
		return nil, err
	}
	var out []Session
	for _, ss := range m {
		if ss.CleanedAt == nil && !ss.Active(now) {
			out = append(out, ss)
		}
	}
	return out, nil
}
