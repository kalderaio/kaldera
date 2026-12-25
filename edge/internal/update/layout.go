package update

import (
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/openkaldera/kaldera/shared/durable"
)

// Files in DATA_DIR. The trial, trial.starts and guard-rolled-back files are shared with the systemd guard script,
// so their names and plain-text formats must not change.
const (
	releasesDir  = "releases"
	currentLink  = "current"
	stateFile    = "update.json"
	trialFile    = "trial"        // line 1: from-path, line 2: to-path
	startsFile   = "trial.starts" // starts counted by the guard
	guardMarker  = "guard-rolled-back"
	binaryName   = "agent"
	downloadGlob = ".download-*"
)

// Blocked is a build that is never tried again automatically.
type Blocked struct {
	Version string `json:"version"`
	SHA256  string `json:"sha256"`
}

// Record is update.json: where the station is with the last build it was asked to run.
type Record struct {
	State    string    `json:"state"`
	Detail   string    `json:"detail,omitempty"`
	From     string    `json:"from,omitempty"`
	To       string    `json:"to"`
	FromPath string    `json:"from_path,omitempty"`
	ToPath   string    `json:"to_path,omitempty"`
	SHA256   string    `json:"sha256,omitempty"`
	Attempts int       `json:"attempts"`
	Started  time.Time `json:"started,omitzero"`
	Since    time.Time `json:"since,omitzero"`
	Blocked  []Blocked `json:"blocked,omitempty"`
}

func (r *Record) blocked(version, sha string) bool {
	for _, b := range r.Blocked {
		if b.Version == version && strings.EqualFold(b.SHA256, sha) {
			return true
		}
	}
	return false
}

func (r *Record) block(version, sha string) {
	if !r.blocked(version, sha) {
		r.Blocked = append(r.Blocked, Blocked{Version: version, SHA256: strings.ToLower(sha)})
	}
}

type layout struct{ dir string }

func (l layout) path(name ...string) string {
	return filepath.Join(append([]string{l.dir}, name...)...)
}
func (l layout) current() string { return l.path(currentLink) }
func (l layout) release(version string) string {
	return l.path(releasesDir, version, binaryName)
}

func (l layout) load() (Record, error) {
	var r Record
	err := durable.ReadJSON(l.path(stateFile), &r)
	if errors.Is(err, fs.ErrNotExist) {
		return Record{}, nil
	}
	return r, err
}

func (l layout) save(r Record) error { return durable.WriteJSON(l.path(stateFile), r) }

// target is the absolute path current points at, or "" when there is no current.
func (l layout) target() string {
	t, err := os.Readlink(l.current())
	if err != nil {
		return ""
	}
	if !filepath.IsAbs(t) {
		t = filepath.Join(l.dir, t)
	}
	return t
}

// point switches current to target atomically: a new symlink renamed over the old one.
func (l layout) point(target string) error {
	tmp := l.current() + ".tmp"
	_ = os.Remove(tmp)
	if err := os.Symlink(target, tmp); err != nil {
		return err
	}
	if err := os.Rename(tmp, l.current()); err != nil {
		return err
	}
	return syncDir(l.dir)
}

func (l layout) writeTrial(from, to string) error {
	_ = os.Remove(l.path(startsFile))
	return writeFileSync(l.path(trialFile), []byte(from+"\n"+to+"\n"), 0o644)
}

func (l layout) clearTrial() {
	_ = os.Remove(l.path(trialFile))
	_ = os.Remove(l.path(startsFile))
}

// bootstrap installs the running build as releases/<version>/agent and points current at it, so a later
// rollback has something to return to.
func (l layout) bootstrap(version string, exe func() (string, error)) error {
	if _, err := os.Lstat(l.current()); err == nil {
		return nil
	}
	dst := l.release(version)
	if _, err := os.Stat(dst); err != nil {
		src, err := exe()
		if err != nil {
			return err
		}
		if err := copyBinary(src, dst); err != nil {
			return fmt.Errorf("install running build: %w", err)
		}
	}
	return l.point(dst)
}

// prune removes every release except the ones kept, and leftover downloads.
func (l layout) prune(keep ...string) {
	dir := l.path(releasesDir)
	if tmps, _ := filepath.Glob(filepath.Join(dir, downloadGlob)); len(tmps) > 0 {
		for _, t := range tmps {
			_ = os.Remove(t)
		}
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		return
	}
	kept := map[string]bool{}
	for _, k := range keep {
		if k != "" {
			kept[filepath.Clean(k)] = true
		}
	}
	for _, e := range entries {
		if !e.IsDir() || kept[filepath.Join(dir, e.Name(), binaryName)] {
			continue
		}
		_ = os.RemoveAll(filepath.Join(dir, e.Name()))
	}
}

func copyBinary(src, dst string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(filepath.Dir(dst), downloadGlob)
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	if _, err := io.Copy(tmp, in); err != nil {
		tmp.Close()
		return err
	}
	return finishBinary(tmp, dst)
}

// finishBinary makes tmp executable, syncs it and renames it to dst.
func finishBinary(tmp *os.File, dst string) error {
	if err := tmp.Chmod(0o755); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Sync(); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
		return err
	}
	if err := os.Rename(tmp.Name(), dst); err != nil {
		return err
	}
	return syncDir(filepath.Dir(dst))
}

func writeFileSync(path string, b []byte, mode os.FileMode) error {
	f, err := os.OpenFile(path, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, mode)
	if err != nil {
		return err
	}
	if _, err := f.Write(b); err != nil {
		f.Close()
		return err
	}
	if err := f.Sync(); err != nil {
		f.Close()
		return err
	}
	return f.Close()
}

func syncDir(dir string) error {
	d, err := os.Open(dir)
	if err != nil {
		return err
	}
	defer d.Close()
	return d.Sync()
}
