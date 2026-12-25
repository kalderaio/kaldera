package fleet

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"sort"
	"sync"

	"github.com/openkaldera/kaldera/shared/durable"
)

type Store interface {
	Releases(ctx context.Context) ([]Release, error) // newest first
	Release(ctx context.Context, flavor, version, platform string) (Release, error)
	// AddRelease stores r unless a release with its flavor, version and platform exists; it returns the stored one
	// and whether r was added.
	AddRelease(ctx context.Context, r Release) (Release, bool, error)
	DeleteRelease(ctx context.Context, flavor, version, platform string) error
	ProgramReleases(ctx context.Context) ([]ProgramRelease, error) // by name, newest first
	ProgramRelease(ctx context.Context, name, version, platform string) (ProgramRelease, error)
	// AddProgramRelease is AddRelease for program releases, keyed by name, version and platform.
	AddProgramRelease(ctx context.Context, r ProgramRelease) (ProgramRelease, bool, error)
	DeleteProgramRelease(ctx context.Context, name, version, platform string) error
	Rollouts(ctx context.Context) ([]*Rollout, error) // newest first
	Rollout(ctx context.Context, id string) (*Rollout, error)
	// PutRollout inserts or replaces r. It returns ErrConflict when r is running or paused and another one is.
	PutRollout(ctx context.Context, r *Rollout) error
	// Locked runs fn while no other replica runs a Locked fn, so rollout changes never interleave.
	Locked(ctx context.Context, fn func(ctx context.Context) error) error
	Ping(ctx context.Context) error
}

func sortReleases(rs []Release) {
	sort.SliceStable(rs, func(i, j int) bool {
		if !rs[i].UploadedAt.Equal(rs[j].UploadedAt) {
			return rs[i].UploadedAt.After(rs[j].UploadedAt)
		}
		if rs[i].Flavor != rs[j].Flavor {
			return rs[i].Flavor < rs[j].Flavor
		}
		if rs[i].Version != rs[j].Version {
			return rs[i].Version > rs[j].Version
		}
		return rs[i].Platform < rs[j].Platform
	})
}

func sortRollouts(rs []*Rollout) {
	sort.SliceStable(rs, func(i, j int) bool {
		if !rs[i].CreatedAt.Equal(rs[j].CreatedAt) {
			return rs[i].CreatedAt.After(rs[j].CreatedAt)
		}
		return rs[i].ID > rs[j].ID
	})
}

func encodeRollout(r *Rollout) ([]byte, error) {
	return json.Marshal(stored{Rollout: *r, Track: r.Track})
}

func decodeRollout(b []byte) (*Rollout, error) {
	var s stored
	if err := json.Unmarshal(b, &s); err != nil {
		return nil, err
	}
	r := s.Rollout
	r.Track = s.Track
	r.Name = rolloutName(r.ID)
	if r.Track.Stations == nil {
		r.Track.Stations = map[string]*Progress{}
	}
	return &r, nil
}

// FileStore is for development (one replica).
type FileStore struct {
	Path string
	mu   sync.Mutex
	lock sync.Mutex
}

type fileDoc struct {
	Releases        []Release         `json:"releases"`
	ProgramReleases []ProgramRelease  `json:"program_releases,omitempty"`
	Rollouts        []json.RawMessage `json:"rollouts"`
}

func (s *FileStore) load() (fileDoc, error) {
	var d fileDoc
	if err := durable.ReadJSON(s.Path, &d); err != nil && !errors.Is(err, os.ErrNotExist) {
		return d, err
	}
	return d, nil
}

func (s *FileStore) write(d fileDoc) error {
	if err := os.MkdirAll(filepath.Dir(s.Path), 0o750); err != nil {
		return err
	}
	return durable.WriteJSON(s.Path, d)
}

func (s *FileStore) Releases(context.Context) ([]Release, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	d, err := s.load()
	if err != nil {
		return nil, err
	}
	sortReleases(d.Releases)
	return d.Releases, nil
}

func (s *FileStore) Release(ctx context.Context, flavor, version, platform string) (Release, error) {
	all, err := s.Releases(ctx)
	if err != nil {
		return Release{}, err
	}
	for _, r := range all {
		if r.Flavor == flavor && r.Version == version && r.Platform == platform {
			return r, nil
		}
	}
	return Release{}, ErrNotFound
}

func (s *FileStore) AddRelease(_ context.Context, r Release) (Release, bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	d, err := s.load()
	if err != nil {
		return Release{}, false, err
	}
	for _, x := range d.Releases {
		if x.Flavor == r.Flavor && x.Version == r.Version && x.Platform == r.Platform {
			return x, false, nil
		}
	}
	d.Releases = append(d.Releases, r)
	return r, true, s.write(d)
}

func (s *FileStore) DeleteRelease(_ context.Context, flavor, version, platform string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	d, err := s.load()
	if err != nil {
		return err
	}
	for i, x := range d.Releases {
		if x.Flavor == flavor && x.Version == version && x.Platform == platform {
			d.Releases = append(d.Releases[:i], d.Releases[i+1:]...)
			return s.write(d)
		}
	}
	return ErrNotFound
}

func (s *FileStore) ProgramReleases(context.Context) ([]ProgramRelease, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	d, err := s.load()
	if err != nil {
		return nil, err
	}
	sortProgramReleases(d.ProgramReleases)
	return d.ProgramReleases, nil
}

func (s *FileStore) ProgramRelease(ctx context.Context, name, version, platform string) (ProgramRelease, error) {
	all, err := s.ProgramReleases(ctx)
	if err != nil {
		return ProgramRelease{}, err
	}
	for _, r := range all {
		if r.Program == name && r.Version == version && r.Platform == platform {
			return r, nil
		}
	}
	return ProgramRelease{}, ErrNotFound
}

func (s *FileStore) AddProgramRelease(_ context.Context, r ProgramRelease) (ProgramRelease, bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	d, err := s.load()
	if err != nil {
		return ProgramRelease{}, false, err
	}
	for _, x := range d.ProgramReleases {
		if x.Program == r.Program && x.Version == r.Version && x.Platform == r.Platform {
			return x, false, nil
		}
	}
	d.ProgramReleases = append(d.ProgramReleases, r)
	return r, true, s.write(d)
}

func (s *FileStore) DeleteProgramRelease(_ context.Context, name, version, platform string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	d, err := s.load()
	if err != nil {
		return err
	}
	for i, x := range d.ProgramReleases {
		if x.Program == name && x.Version == version && x.Platform == platform {
			d.ProgramReleases = append(d.ProgramReleases[:i], d.ProgramReleases[i+1:]...)
			return s.write(d)
		}
	}
	return ErrNotFound
}

func (s *FileStore) rollouts() (fileDoc, []*Rollout, error) {
	d, err := s.load()
	if err != nil {
		return d, nil, err
	}
	out := make([]*Rollout, 0, len(d.Rollouts))
	for _, raw := range d.Rollouts {
		r, err := decodeRollout(raw)
		if err != nil {
			return d, nil, err
		}
		out = append(out, r)
	}
	return d, out, nil
}

func (s *FileStore) Rollouts(context.Context) ([]*Rollout, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	_, out, err := s.rollouts()
	sortRollouts(out)
	return out, err
}

func (s *FileStore) Rollout(ctx context.Context, id string) (*Rollout, error) {
	all, err := s.Rollouts(ctx)
	if err != nil {
		return nil, err
	}
	for _, r := range all {
		if r.ID == id {
			return r, nil
		}
	}
	return nil, ErrNotFound
}

func (s *FileStore) PutRollout(_ context.Context, r *Rollout) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	d, all, err := s.rollouts()
	if err != nil {
		return err
	}
	raw, err := encodeRollout(r)
	if err != nil {
		return err
	}
	at := -1
	for i, x := range all {
		if x.ID == r.ID {
			at = i
		} else if r.Active() && x.Active() {
			return ErrConflict
		}
	}
	if at < 0 {
		d.Rollouts = append(d.Rollouts, raw)
	} else {
		d.Rollouts[at] = raw
	}
	return s.write(d)
}

func (s *FileStore) Locked(ctx context.Context, fn func(context.Context) error) error {
	s.lock.Lock()
	defer s.lock.Unlock()
	return fn(ctx)
}

func (s *FileStore) Ping(context.Context) error { return nil }
