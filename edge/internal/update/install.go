package update

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"net/http"
	"os"
	"strings"

	"github.com/openkaldera/kaldera/contracts/go/wire"
)

// refusal is an install error that is the build's fault; it is remembered so the build is not tried again.
type refusal string

func (r refusal) Error() string { return string(r) }

// install downloads, checks and installs rel, records the trial and points current at the new build.
func (u *Updater) install(ctx context.Context, rel *wire.AgentRelease) error {
	dir := u.l.path(releasesDir)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(dir, downloadGlob)
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	if err := u.download(ctx, rel, tmp); err != nil {
		tmp.Close()
		return err
	}
	to := u.l.release(rel.Version)
	if err := finishBinary(tmp, to); err != nil {
		return err
	}

	from := u.l.target()
	if from == "" {
		if from, err = u.opt.Executable(); err != nil {
			return err
		}
	}
	u.mu.Lock()
	blocked := u.rec.Blocked
	u.mu.Unlock()
	rec := Record{State: StateTrial, From: u.opt.Version, To: rel.Version, FromPath: from, ToPath: to,
		SHA256: strings.ToLower(rel.SHA256), Started: u.opt.Now().UTC(), Blocked: blocked}
	if err := u.persist(rec); err != nil {
		return err
	}
	if err := u.l.writeTrial(from, to); err != nil {
		return err
	}
	return u.l.point(to)
}

func (u *Updater) download(ctx context.Context, rel *wire.AgentRelease, w io.Writer) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.opt.FleetURL+rel.URL, nil)
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+u.opt.Token)
	resp, err := u.opt.HTTP.Do(req)
	if err != nil {
		return fmt.Errorf("download: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		msg, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
		return fmt.Errorf("download: status %d: %s", resp.StatusCode, strings.TrimSpace(string(msg)))
	}
	if h := resp.Header.Get("X-Content-SHA256"); h != "" && !strings.EqualFold(h, rel.SHA256) {
		return refusal("the fleet service serves a build with another hash than the signed one")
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
		return refusal(fmt.Sprintf("download is %s bytes, %d declared", sizeText(n, rel.Size), rel.Size))
	}
	if got := hex.EncodeToString(h.Sum(nil)); !strings.EqualFold(got, rel.SHA256) {
		return refusal("downloaded bytes do not match the signed hash")
	}
	return nil
}

func sizeText(n, declared int64) string {
	if n > declared {
		return "more than " + fmt.Sprint(declared)
	}
	return fmt.Sprint(n)
}
