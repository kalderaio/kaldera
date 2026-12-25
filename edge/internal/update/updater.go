// Package update installs new station agent builds named by the desired state and keeps the previous build to
// return to. A build runs only if its signature verifies with a release key the station was installed with.
//
// States (update.json, reported in heartbeats): downloading → trial (the new build runs, unconfirmed) → confirmed,
// or rolled_back when it restarts too often or the systemd guard restored the previous build. refused (does not
// verify or does not fit) and rolled_back builds are never tried again for the same version and hash; failed ones
// (a download error) are retried on the next poll.
package update

import (
	"context"
	"crypto/ed25519"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/wire"
	"github.com/openkaldera/kaldera/shared/release"
)

const (
	StateDownloading = "downloading"
	StateTrial       = "trial"
	StateConfirmed   = "confirmed"
	StateRolledBack  = "rolled_back"
	StateRefused     = "refused"
	StateFailed      = "failed"
)

// MaxAttempts is how many times the agent starts a new build before it gives up on it.
const MaxAttempts = 3

const maxSize = 512 << 20

// ErrRestart stops the agent so it can re-execute itself into the build current now points at.
var ErrRestart = errors.New("update: restart into the new build")

type Options struct {
	DataDir  string
	Version  string // the running build
	Flavor   string // of the running build; default release.Standard
	FleetURL string // empty turns updates off
	Token    string
	Keys     []ed25519.PublicKey
	// KeysProblem says why Keys is empty; it is the refusal detail.
	KeysProblem  string
	ConfirmAfter time.Duration
	Platform     string // default Platform()
	HTTP         *http.Client
	Now          func() time.Time
	Executable   func() (string, error)
}

type Updater struct {
	opt Options
	l   layout

	mu         sync.Mutex
	rec        Record
	status     *wire.UpdateStatus
	busy       bool
	trialSince time.Time
	installed  chan struct{}
	once       sync.Once
}

func New(opt Options) (*Updater, error) {
	dir, err := filepath.Abs(opt.DataDir)
	if err != nil {
		return nil, err
	}
	opt.DataDir = dir
	if opt.Platform == "" {
		opt.Platform = Platform()
	}
	if opt.Flavor == "" {
		opt.Flavor = release.Standard
	}
	if opt.HTTP == nil {
		opt.HTTP = &http.Client{Timeout: 30 * time.Minute}
	}
	if opt.Now == nil {
		opt.Now = time.Now
	}
	if opt.Executable == nil {
		opt.Executable = os.Executable
	}
	if opt.ConfirmAfter <= 0 {
		opt.ConfirmAfter = 10 * time.Minute
	}
	if opt.KeysProblem == "" && len(opt.Keys) == 0 {
		opt.KeysProblem = "no release keys configured"
	}
	opt.FleetURL = strings.TrimRight(opt.FleetURL, "/")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return nil, err
	}
	u := &Updater{opt: opt, l: layout{dir}, installed: make(chan struct{})}
	if u.rec, err = u.l.load(); err != nil {
		return nil, err
	}
	if u.rec.State != "" {
		u.status = statusOf(u.rec)
	}
	return u, nil
}

// LoadKeys reads the release public keys; the second value is the problem to report when there are none.
func LoadKeys(path string) ([]ed25519.PublicKey, string) {
	if path == "" {
		return nil, "no release keys configured"
	}
	b, err := os.ReadFile(path)
	if err != nil {
		return nil, "release keys: " + err.Error()
	}
	keys, err := release.ParsePublicKeys(string(b))
	if err != nil {
		return nil, "release keys: " + err.Error()
	}
	return keys, ""
}

func statusOf(r Record) *wire.UpdateStatus {
	return &wire.UpdateStatus{Target: r.To, State: r.State, Detail: r.Detail, Since: r.Since}
}

// Status is the update state for the heartbeat; nil before any release was offered.
func (u *Updater) Status() *wire.UpdateStatus {
	u.mu.Lock()
	defer u.mu.Unlock()
	if u.status == nil {
		return nil
	}
	s := *u.status
	return &s
}

// Installed is closed once a new build is in place and current points at it; the agent then stops with ErrRestart.
func (u *Updater) Installed() <-chan struct{} { return u.installed }

// Enabled reports whether a fleet service is configured.
func (u *Updater) Enabled() bool { return u.opt.FleetURL != "" }

// Bootstrap makes sure current names a build, installing the running one when it does not.
func (u *Updater) Bootstrap() error { return u.l.bootstrap(u.opt.Version, u.opt.Executable) }

// Current is the path the agent re-executes into.
func (u *Updater) Current() string { return u.l.current() }

// setStatus records a state that is not persisted (downloading, failed, a configuration refusal).
func (u *Updater) setStatus(target, state, detail string) {
	u.mu.Lock()
	defer u.mu.Unlock()
	if u.status != nil && u.status.Target == target && u.status.State == state && u.status.Detail == detail {
		return
	}
	u.status = &wire.UpdateStatus{Target: target, State: state, Detail: detail, Since: u.opt.Now().UTC()}
	slog.Info("agent update", "target", target, "state", state, "detail", detail)
}

// persist stores rec as the new state and reports it. The caller holds no lock.
func (u *Updater) persist(rec Record) error {
	rec.Since = u.opt.Now().UTC()
	u.mu.Lock()
	defer u.mu.Unlock()
	if err := u.l.save(rec); err != nil {
		return err
	}
	u.rec = rec
	u.status = statusOf(rec)
	slog.Info("agent update", "target", rec.To, "state", rec.State, "detail", rec.Detail)
	return nil
}

func (u *Updater) refuse(rel *wire.AgentRelease, detail string) {
	u.mu.Lock()
	rec := u.rec
	u.mu.Unlock()
	rec = Record{State: StateRefused, Detail: detail, To: rel.Version, SHA256: strings.ToLower(rel.SHA256), Blocked: rec.Blocked}
	rec.block(rel.Version, rel.SHA256)
	if err := u.persist(rec); err != nil {
		slog.Warn("agent update: save state", "err", err)
	}
}

// Offer starts installing rel in the background when it names a build this station should try. It never blocks
// on the network.
func (u *Updater) Offer(ctx context.Context, rel *wire.AgentRelease) {
	if rel == nil || rel.Version == u.opt.Version {
		return
	}
	u.mu.Lock()
	skip := u.busy || u.rec.blocked(rel.Version, rel.SHA256) || u.rec.State == StateTrial
	if !skip {
		u.busy = true
	}
	u.mu.Unlock()
	if skip {
		return
	}
	done := func() { u.mu.Lock(); u.busy = false; u.mu.Unlock() }

	// Configuration problems are not remembered against the build: fixing the configuration and restarting retries.
	switch {
	case u.opt.FleetURL == "":
		u.setStatus(rel.Version, StateRefused, "updates off: FLEET_URL not configured")
		done()
		return
	case len(u.opt.Keys) == 0:
		u.setStatus(rel.Version, StateRefused, u.opt.KeysProblem)
		done()
		return
	}
	if detail := u.check(rel); detail != "" {
		u.refuse(rel, detail)
		done()
		return
	}
	go func() {
		defer done()
		u.setStatus(rel.Version, StateDownloading, "")
		if err := u.install(ctx, rel); err != nil {
			var r refusal
			if errors.As(err, &r) {
				u.refuse(rel, string(r))
				return
			}
			u.setStatus(rel.Version, StateFailed, err.Error())
			return
		}
		u.once.Do(func() { close(u.installed) })
	}()
}

// check refuses a release that does not fit this station or whose signature does not verify.
func (u *Updater) check(rel *wire.AgentRelease) string {
	if err := release.CheckAgent(rel.Flavor, rel.Version, rel.Platform); err != nil {
		return err.Error()
	}
	if rel.Flavor != u.opt.Flavor {
		return fmt.Sprintf("build is the %s agent, this station runs the %s agent", rel.Flavor, u.opt.Flavor)
	}
	if rel.Platform != u.opt.Platform {
		return fmt.Sprintf("build is for %s, this station runs %s", rel.Platform, u.opt.Platform)
	}
	if rel.Size <= 0 || rel.Size > maxSize {
		return fmt.Sprintf("declared size %d is out of range", rel.Size)
	}
	if !strings.HasPrefix(rel.URL, "/") || strings.HasPrefix(rel.URL, "//") {
		return "download url is not a path on the fleet service"
	}
	// The signature covers the declared hash; the downloaded bytes are then checked against it.
	if err := release.Verify(u.opt.Keys, rel.Flavor, rel.Version, rel.Platform, rel.SHA256, rel.Signature); err != nil {
		return "signature does not verify with a trusted release key"
	}
	return ""
}

// Handover re-executes the process into current. If the new build cannot be executed at all, the previous build
// is restored and executed instead.
func (u *Updater) Handover() error {
	err := Exec(u.l.current())
	slog.Error("agent update: cannot execute the new build; rolling back", "err", err)
	if rerr := u.rollback(fmt.Sprintf("the new build does not execute: %v", err)); rerr != nil {
		return errors.Join(err, rerr)
	}
	return Exec(u.l.current())
}

// Exec replaces the process with path, keeping its arguments and environment.
func Exec(path string) error {
	return syscall.Exec(path, os.Args, os.Environ())
}
