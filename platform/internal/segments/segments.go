// Package segments stores segment streams: one file per interval (GNSS RINEX, camera images, spectra). Bytes go to
// the object store, content-addressed by SHA-256; only a metadata record (wire.Segment) travels on Kafka. The same
// file uploaded twice is stored once.
package segments

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/objectstore"
)

// Topic carries segment metadata records, keyed by SID.
const Topic = "segment.meta.v1"

// MaxBytes bounds one upload (a daily high-rate RINEX file is tens of MB; video clips are cut to fit).
const MaxBytes = 512 << 20

// Store holds segment bytes by key.
type Store interface {
	Has(ctx context.Context, key string) (bool, error)
	Put(ctx context.Context, key string, r io.Reader, size int64, contentType string) error
	Open(ctx context.Context, key string) (io.ReadCloser, error)
	// OpenRange streams length bytes from offset; Size is the object's length. Both return ErrNotFound when missing.
	OpenRange(ctx context.Context, key string, offset, length int64) (io.ReadCloser, error)
	Size(ctx context.Context, key string) (int64, error)
	// Delete removes a key; a missing key is not an error.
	Delete(ctx context.Context, key string) error
}

var ErrNotFound = errors.New("segments: no such segment")

// Key is where a segment lives: segments/<sid>/<year>/<day of year>/<sha256>. The hash makes it content-addressed;
// the date keeps listings by day cheap.
func Key(sid string, start time.Time, sha string) string {
	t := start.UTC()
	return fmt.Sprintf("segments/%s/%04d/%03d/%s", strings.TrimPrefix(sid, "FDSN:"), t.Year(), t.YearDay(), sha)
}

// Received is an upload that was stored.
type Received struct {
	SHA256 string
	Size   int64
	Key    string
	New    bool // false when the same content was already stored
}

// Receive reads body to a temporary file while hashing it, checks the declared SHA-256 (when given), and stores it
// unless the same content is already there. Nothing is stored when the hash does not match.
func Receive(ctx context.Context, st Store, sid string, start time.Time, declaredSHA, contentType string, body io.Reader) (Received, error) {
	tmp, err := os.CreateTemp("", "segment-*")
	if err != nil {
		return Received{}, err
	}
	defer os.Remove(tmp.Name())
	defer tmp.Close()
	h := sha256.New()
	n, err := io.Copy(io.MultiWriter(tmp, h), io.LimitReader(body, MaxBytes+1))
	if err != nil {
		return Received{}, err
	}
	if n > MaxBytes {
		return Received{}, fmt.Errorf("segments: larger than %d MB", MaxBytes>>20)
	}
	if n == 0 {
		return Received{}, errors.New("segments: empty file")
	}
	sum := hex.EncodeToString(h.Sum(nil))
	if declaredSHA != "" && !strings.EqualFold(declaredSHA, sum) {
		return Received{}, fmt.Errorf("segments: SHA-256 mismatch: declared %s, received %s", declaredSHA, sum)
	}
	r := Received{SHA256: sum, Size: n, Key: Key(sid, start, sum)}
	has, err := st.Has(ctx, r.Key)
	if err != nil {
		return Received{}, err
	}
	if has {
		return r, nil
	}
	if _, err := tmp.Seek(0, io.SeekStart); err != nil {
		return Received{}, err
	}
	if err := st.Put(ctx, r.Key, tmp, n, contentType); err != nil {
		return Received{}, err
	}
	r.New = true
	return r, nil
}

// DirStore keeps segments under a directory (development).
type DirStore struct{ Dir string }

func (d DirStore) path(key string) string { return filepath.Join(d.Dir, filepath.FromSlash(key)) }

func (d DirStore) Has(_ context.Context, key string) (bool, error) {
	_, err := os.Stat(d.path(key))
	if errors.Is(err, os.ErrNotExist) {
		return false, nil
	}
	return err == nil, err
}

func (d DirStore) Put(_ context.Context, key string, r io.Reader, _ int64, _ string) error {
	p := d.path(key)
	if err := os.MkdirAll(filepath.Dir(p), 0o750); err != nil {
		return err
	}
	f, err := os.CreateTemp(filepath.Dir(p), ".part-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	if _, err := io.Copy(f, r); err != nil {
		f.Close()
		return err
	}
	if err := f.Sync(); err != nil {
		f.Close()
		return err
	}
	if err := f.Close(); err != nil {
		return err
	}
	return os.Rename(f.Name(), p)
}

func (d DirStore) Open(_ context.Context, key string) (io.ReadCloser, error) {
	f, err := os.Open(d.path(key))
	if errors.Is(err, os.ErrNotExist) {
		return nil, ErrNotFound
	}
	return f, err
}

func (d DirStore) OpenRange(_ context.Context, key string, offset, length int64) (io.ReadCloser, error) {
	f, err := os.Open(d.path(key))
	if errors.Is(err, os.ErrNotExist) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	return struct {
		io.Reader
		io.Closer
	}{io.NewSectionReader(f, offset, length), f}, nil
}

func (d DirStore) Size(_ context.Context, key string) (int64, error) {
	info, err := os.Stat(d.path(key))
	if errors.Is(err, os.ErrNotExist) {
		return 0, ErrNotFound
	}
	if err != nil {
		return 0, err
	}
	return info.Size(), nil
}

func (d DirStore) Delete(_ context.Context, key string) error {
	err := os.Remove(d.path(key))
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	return err
}

// S3Store keeps segments in a bucket.
type S3Store struct{ Bucket *objectstore.Bucket }

func (s S3Store) Has(ctx context.Context, key string) (bool, error) { return s.Bucket.Exists(ctx, key) }

func (s S3Store) Put(ctx context.Context, key string, r io.Reader, size int64, ct string) error {
	return s.Bucket.PutReader(ctx, key, r, size, ct)
}

func (s S3Store) Open(ctx context.Context, key string) (io.ReadCloser, error) {
	rc, err := s.Bucket.Open(ctx, key)
	if errors.Is(err, objectstore.ErrNotFound) {
		return nil, ErrNotFound
	}
	return rc, err
}

func (s S3Store) OpenRange(ctx context.Context, key string, offset, length int64) (io.ReadCloser, error) {
	rc, err := s.Bucket.OpenRange(ctx, key, offset, length)
	if errors.Is(err, objectstore.ErrNotFound) {
		return nil, ErrNotFound
	}
	return rc, err
}

func (s S3Store) Size(ctx context.Context, key string) (int64, error) {
	n, err := s.Bucket.Size(ctx, key)
	if errors.Is(err, objectstore.ErrNotFound) {
		return 0, ErrNotFound
	}
	return n, err
}

func (s S3Store) Delete(ctx context.Context, key string) error { return s.Bucket.Delete(ctx, key) }

// FromEnv opens the store: SEGMENTS_BACKEND dir (default, SEGMENTS_DIR) or s3 (S3_*, bucket default
// kaldera-segments). A cold tier is added with SEGMENTS_COLD_DIR (dir) or SEGMENTS_COLD_BUCKET (s3, same endpoint).
func FromEnv(ctx context.Context) (Store, string, error) {
	switch b := os.Getenv("SEGMENTS_BACKEND"); b {
	case "", "dir":
		dir := os.Getenv("SEGMENTS_DIR")
		if dir == "" {
			dir = ".state/segments"
		}
		if cold := os.Getenv("SEGMENTS_COLD_DIR"); cold != "" {
			return &Tiered{Hot: DirStore{Dir: dir}, Cold: DirStore{Dir: cold}}, "dir:" + dir + " cold dir:" + cold, nil
		}
		return DirStore{Dir: dir}, "dir:" + dir, nil
	case "s3":
		cfg, err := objectstore.ConfigFromEnv("kaldera-segments")
		if err != nil {
			return nil, "", err
		}
		bkt, err := objectstore.New(ctx, cfg)
		if err != nil {
			return nil, "", err
		}
		if cold := os.Getenv("SEGMENTS_COLD_BUCKET"); cold != "" {
			cfg.Bucket = cold
			cb, err := objectstore.New(ctx, cfg)
			if err != nil {
				return nil, "", err
			}
			return &Tiered{Hot: S3Store{Bucket: bkt}, Cold: S3Store{Bucket: cb}}, "s3://" + bkt.Name() + " cold s3://" + cb.Name(), nil
		}
		return S3Store{Bucket: bkt}, "s3://" + bkt.Name(), nil
	default:
		return nil, "", fmt.Errorf("segments: SEGMENTS_BACKEND must be dir or s3, not %q", b)
	}
}
