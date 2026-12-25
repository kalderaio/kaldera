// Package fleet keeps signed station agent builds and rolls them out to stations ring by ring, through the
// device service's desired state.
package fleet

import (
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/wire"
	"github.com/openkaldera/kaldera/platform/internal/objectstore"
	"github.com/openkaldera/kaldera/shared/release"
)

// MaxBytes bounds one build.
const MaxBytes = 256 << 20

var (
	ErrNotFound = errors.New("fleet: not found")
	ErrConflict = errors.New("fleet: conflict")
)

type Release struct {
	Name       string    `json:"name"`
	Flavor     string    `json:"flavor"`
	Version    string    `json:"version"`
	Platform   string    `json:"platform"`
	SHA256     string    `json:"sha256"`
	Size       int64     `json:"size"`
	Signature  string    `json:"signature"`
	URL        string    `json:"url"`
	UploadedAt time.Time `json:"uploaded_at"`
	UploadedBy string    `json:"uploaded_by"`
}

func DownloadPath(flavor, version, platform string) string {
	return "/v1/releases/" + flavor + "/" + version + "/" + platform
}

func BlobKey(flavor, version, platform string) string {
	return "releases/" + flavor + "/" + version + "/" + platform
}

func (r Release) Agent() *wire.AgentRelease {
	return &wire.AgentRelease{Flavor: r.Flavor, Version: r.Version, Platform: r.Platform, SHA256: r.SHA256, Size: r.Size,
		Signature: r.Signature, URL: DownloadPath(r.Flavor, r.Version, r.Platform)}
}

// Upload is a build read to a temporary file, hashed and verified, not yet stored.
type Upload struct {
	Release
	spooled
}

// spooled is an upload's temporary file.
type spooled struct{ file *os.File }

func (u spooled) Close() {
	u.file.Close()
	os.Remove(u.file.Name())
}

// ErrSignature means the signature does not verify with a trusted key.
var ErrSignature = release.ErrBadSignature

// ReadUpload reads body while hashing it and verifies the signature over the hash; the caller must Close it.
func ReadUpload(keys []ed25519.PublicKey, flavor, version, platform, signature string, body io.Reader) (*Upload, error) {
	if err := release.CheckAgent(flavor, version, platform); err != nil {
		return nil, err
	}
	file, sum, n, err := spool(body)
	if err != nil {
		return nil, err
	}
	u := &Upload{spooled: spooled{file}}
	if err := release.Verify(keys, flavor, version, platform, sum, signature); err != nil {
		u.Close()
		return nil, err
	}
	u.Release = Release{Name: agentReleaseName(flavor, version, platform), Flavor: flavor, Version: version, Platform: platform,
		SHA256: sum, Size: n, Signature: signature, URL: DownloadPath(flavor, version, platform)}
	return u, nil
}

// spool copies body, at most MaxBytes, to a temporary file and hashes it.
func spool(body io.Reader) (*os.File, string, int64, error) {
	tmp, err := os.CreateTemp("", "release-*")
	if err != nil {
		return nil, "", 0, err
	}
	h := sha256.New()
	n, err := io.Copy(io.MultiWriter(tmp, h), io.LimitReader(body, MaxBytes+1))
	switch {
	case err != nil:
	case n > MaxBytes:
		err = fmt.Errorf("fleet: a build is at most %d MB", MaxBytes>>20)
	case n == 0:
		err = errors.New("fleet: empty build")
	}
	if err != nil {
		tmp.Close()
		os.Remove(tmp.Name())
		return nil, "", 0, err
	}
	return tmp, hex.EncodeToString(h.Sum(nil)), n, nil
}

func (u spooled) Reader() (io.Reader, error) {
	_, err := u.file.Seek(0, io.SeekStart)
	return u.file, err
}

// Blobs holds build bytes by key.
type Blobs interface {
	Put(ctx context.Context, key string, r io.Reader, size int64) error
	Open(ctx context.Context, key string) (io.ReadCloser, error)
	Delete(ctx context.Context, key string) error
}

// DirBlobs keeps builds under a directory (development).
type DirBlobs struct{ Dir string }

func (d DirBlobs) path(key string) string { return filepath.Join(d.Dir, filepath.FromSlash(key)) }

func (d DirBlobs) Put(_ context.Context, key string, r io.Reader, _ int64) error {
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

func (d DirBlobs) Open(_ context.Context, key string) (io.ReadCloser, error) {
	f, err := os.Open(d.path(key))
	if errors.Is(err, os.ErrNotExist) {
		return nil, ErrNotFound
	}
	return f, err
}

func (d DirBlobs) Delete(_ context.Context, key string) error {
	err := os.Remove(d.path(key))
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	return err
}

// S3Blobs keeps builds in a bucket.
type S3Blobs struct{ Bucket *objectstore.Bucket }

func (s S3Blobs) Put(ctx context.Context, key string, r io.Reader, size int64) error {
	return s.Bucket.PutReader(ctx, key, r, size, "application/octet-stream")
}

func (s S3Blobs) Open(ctx context.Context, key string) (io.ReadCloser, error) {
	rc, err := s.Bucket.Open(ctx, key)
	if errors.Is(err, objectstore.ErrNotFound) {
		return nil, ErrNotFound
	}
	return rc, err
}

func (s S3Blobs) Delete(ctx context.Context, key string) error { return s.Bucket.Delete(ctx, key) }

// BlobsFromEnv opens FLEET_BLOB_BACKEND dir (default, FLEET_BLOB_DIR) or s3 (S3_*, bucket default
// kaldera-releases).
func BlobsFromEnv(ctx context.Context, defaultDir string) (Blobs, string, error) {
	switch b := os.Getenv("FLEET_BLOB_BACKEND"); b {
	case "", "dir":
		dir := os.Getenv("FLEET_BLOB_DIR")
		if dir == "" {
			dir = defaultDir
		}
		return DirBlobs{Dir: dir}, "dir:" + dir, nil
	case "s3":
		cfg, err := objectstore.ConfigFromEnv("kaldera-releases")
		if err != nil {
			return nil, "", err
		}
		bkt, err := objectstore.New(ctx, cfg)
		if err != nil {
			return nil, "", err
		}
		return S3Blobs{Bucket: bkt}, "s3://" + bkt.Name(), nil
	default:
		return nil, "", fmt.Errorf("fleet: FLEET_BLOB_BACKEND must be dir or s3, not %q", b)
	}
}
