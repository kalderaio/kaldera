package programs

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"strings"

	"github.com/openkaldera/kaldera/contracts/go/wire"
	"github.com/openkaldera/kaldera/shared/release"
)

const (
	maxSize     = 512 << 20
	maxUnpacked = 1 << 30
)

// refusal is an install error that is the release's fault; the release is blocked.
type refusal string

func (r refusal) Error() string { return string(r) }

// check refuses a release that does not fit this station or whose signature does not verify.
func (s *Supervisor) check(name string, rel *wire.ProgramRelease) string {
	if rel.Name != name {
		return fmt.Sprintf("the release is for program %q", rel.Name)
	}
	if err := release.CheckProgram(rel.Name, rel.Version, rel.Platform); err != nil {
		return err.Error()
	}
	if rel.Platform != "any" && rel.Platform != s.opt.Platform {
		return fmt.Sprintf("release is for %s, this station runs %s", rel.Platform, s.opt.Platform)
	}
	if rel.Size <= 0 || rel.Size > maxSize {
		return fmt.Sprintf("declared size %d is out of range", rel.Size)
	}
	if !strings.HasPrefix(rel.URL, "/") || strings.HasPrefix(rel.URL, "//") {
		return "download url is not a path on the fleet service"
	}
	// The signature covers the declared hash; the downloaded bytes are then checked against it.
	if err := release.VerifyProgram(s.opt.Keys, rel.Name, rel.Version, rel.Platform, rel.SHA256, rel.Signature); err != nil {
		return "signature does not verify with a trusted release key"
	}
	return ""
}

// install downloads, checks and unpacks rel into its version directory, which appears only complete.
func (s *Supervisor) install(ctx context.Context, name string, rel *wire.ProgramRelease) error {
	pdir := s.progDir(name)
	if err := os.MkdirAll(pdir, 0o750); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(pdir, ".download-*")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	defer tmp.Close()
	if err := s.download(ctx, rel, tmp); err != nil {
		return err
	}
	if _, err := tmp.Seek(0, io.SeekStart); err != nil {
		return err
	}
	work, err := os.MkdirTemp(pdir, ".unpack-*")
	if err != nil {
		return err
	}
	defer os.RemoveAll(work)
	m, err := release.Unpack(tmp, filepath.Join(work, "v"), maxUnpacked)
	if err != nil {
		var pe *fs.PathError
		if errors.As(err, &pe) {
			return err // the station's disk, not the bundle
		}
		return refusal("bundle: " + err.Error())
	}
	if m.Name != rel.Name || m.Version != rel.Version {
		return refusal(fmt.Sprintf("the bundle's manifest is %s %s, the release %s %s", m.Name, m.Version, rel.Name, rel.Version))
	}
	dst := s.versionDir(name, rel.Version)
	if err := os.RemoveAll(dst); err != nil {
		return err
	}
	return os.Rename(filepath.Join(work, "v"), dst)
}

func (s *Supervisor) download(ctx context.Context, rel *wire.ProgramRelease, w io.Writer) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, s.opt.FleetURL+rel.URL, nil)
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+s.opt.Token)
	resp, err := s.opt.HTTP.Do(req)
	if err != nil {
		return fmt.Errorf("download: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		msg, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
		return fmt.Errorf("download: status %d: %s", resp.StatusCode, strings.TrimSpace(string(msg)))
	}
	if h := resp.Header.Get("X-Content-SHA256"); h != "" && !strings.EqualFold(h, rel.SHA256) {
		return refusal("the fleet service serves a bundle with another hash than the signed one")
	}
	if resp.ContentLength > rel.Size {
		return refusal(fmt.Sprintf("download is %d bytes, %d declared", resp.ContentLength, rel.Size))
	}
	h := sha256.New()
	n, err := io.Copy(io.MultiWriter(w, h), io.LimitReader(resp.Body, rel.Size+1))
	if err != nil {
		return fmt.Errorf("download: %w", err)
	}
	if n != rel.Size {
		return refusal(fmt.Sprintf("download is %d bytes, %d declared", n, rel.Size))
	}
	if got := hex.EncodeToString(h.Sum(nil)); !strings.EqualFold(got, rel.SHA256) {
		return refusal("downloaded bytes do not match the signed hash")
	}
	return nil
}
