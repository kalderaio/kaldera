package segments

import (
	"context"
	"errors"
	"fmt"
	"io"
)

// Tiered keeps new segments in Hot and moves old ones to Cold (a cheaper bucket or disk). Reads look in both.
type Tiered struct {
	Hot, Cold Store
}

func (t *Tiered) Has(ctx context.Context, key string) (bool, error) {
	if ok, err := t.Hot.Has(ctx, key); ok || err != nil {
		return ok, err
	}
	return t.Cold.Has(ctx, key)
}

func (t *Tiered) Put(ctx context.Context, key string, r io.Reader, size int64, ct string) error {
	return t.Hot.Put(ctx, key, r, size, ct)
}

func (t *Tiered) Open(ctx context.Context, key string) (io.ReadCloser, error) {
	rc, err := t.Hot.Open(ctx, key)
	if errors.Is(err, ErrNotFound) {
		return t.Cold.Open(ctx, key)
	}
	return rc, err
}

func (t *Tiered) OpenRange(ctx context.Context, key string, offset, length int64) (io.ReadCloser, error) {
	rc, err := t.Hot.OpenRange(ctx, key, offset, length)
	if errors.Is(err, ErrNotFound) {
		return t.Cold.OpenRange(ctx, key, offset, length)
	}
	return rc, err
}

func (t *Tiered) Size(ctx context.Context, key string) (int64, error) {
	n, err := t.Hot.Size(ctx, key)
	if errors.Is(err, ErrNotFound) {
		return t.Cold.Size(ctx, key)
	}
	return n, err
}

func (t *Tiered) Delete(ctx context.Context, key string) error {
	return errors.Join(t.Hot.Delete(ctx, key), t.Cold.Delete(ctx, key))
}

// ErrNoColdTier: the store has no cold tier to move to.
var ErrNoColdTier = errors.New("segments: no cold tier configured")

// MoveCold copies key to the cold tier, checks its size there, then removes the hot copy. A key already cold is left.
func MoveCold(ctx context.Context, st Store, key string) error {
	t, ok := st.(*Tiered)
	if !ok {
		return ErrNoColdTier
	}
	size, err := t.Hot.Size(ctx, key)
	if errors.Is(err, ErrNotFound) {
		if _, err := t.Cold.Size(ctx, key); err != nil {
			return err
		}
		return nil
	}
	if err != nil {
		return err
	}
	rc, err := t.Hot.Open(ctx, key)
	if err != nil {
		return err
	}
	err = t.Cold.Put(ctx, key, rc, size, "application/octet-stream")
	rc.Close()
	if err != nil {
		return err
	}
	if got, err := t.Cold.Size(ctx, key); err != nil || got != size {
		return fmt.Errorf("segments: cold copy of %s is %d bytes, want %d: %v", key, got, size, err)
	}
	return t.Hot.Delete(ctx, key)
}

// Seeker reads a stored segment as an io.ReadSeeker for http.ServeContent: each read after a seek is one ranged
// request, so a player can seek in a long clip without downloading it whole.
type Seeker struct {
	ctx  context.Context
	st   Store
	key  string
	size int64
	pos  int64
	rc   io.ReadCloser
}

func NewSeeker(ctx context.Context, st Store, key string) (*Seeker, error) {
	n, err := st.Size(ctx, key)
	if err != nil {
		return nil, err
	}
	return &Seeker{ctx: ctx, st: st, key: key, size: n}, nil
}

func (s *Seeker) Read(p []byte) (int, error) {
	if s.pos >= s.size {
		return 0, io.EOF
	}
	if s.rc == nil {
		rc, err := s.st.OpenRange(s.ctx, s.key, s.pos, s.size-s.pos)
		if err != nil {
			return 0, err
		}
		s.rc = rc
	}
	n, err := s.rc.Read(p)
	s.pos += int64(n)
	if errors.Is(err, io.EOF) && s.pos < s.size {
		err = io.ErrUnexpectedEOF
	}
	return n, err
}

func (s *Seeker) Seek(offset int64, whence int) (int64, error) {
	var to int64
	switch whence {
	case io.SeekStart:
		to = offset
	case io.SeekCurrent:
		to = s.pos + offset
	case io.SeekEnd:
		to = s.size + offset
	default:
		return s.pos, errors.New("segments: bad whence")
	}
	if to < 0 {
		return s.pos, errors.New("segments: seek before start")
	}
	if to != s.pos {
		s.Close()
		s.pos = to
	}
	return to, nil
}

func (s *Seeker) Close() error {
	if s.rc == nil {
		return nil
	}
	err := s.rc.Close()
	s.rc = nil
	return err
}
