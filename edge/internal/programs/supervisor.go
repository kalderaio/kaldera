// Package programs installs and supervises the programs a station's desired state names. A program is a signed
// bundle whose manifest says what to run; it is verified with the same release keys as the agent's own builds.
//
// Per program: a release is downloaded, verified and unpacked beside the running version, which is then stopped
// and the new one started on trial. Running ConfirmAfter without exiting confirms it; exiting more than
// MaxTrialExits times first rolls back to the previous version and blocks the release. A first install has nothing
// to roll back to: it is reported failed and keeps restarting with backoff. refused releases (do not verify or do
// not fit) are blocked too; failed downloads are retried on the next desired state.
package programs

import (
	"context"
	"crypto/ed25519"
	"errors"
	"fmt"
	"log/slog"
	"maps"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/wire"
	"github.com/openkaldera/kaldera/edge/internal/update"
	"github.com/openkaldera/kaldera/shared/durable"
	"github.com/openkaldera/kaldera/shared/release"
)

const (
	StateDownloading = "downloading"
	StateTrial       = "trial"
	StateConfirmed   = "confirmed"
	StateRolledBack  = "rolled_back"
	StateRefused     = "refused"
	StateFailed      = "failed"

	RunRunning = "running"
	RunBackoff = "backoff"
	RunStopped = "stopped"
	RunAbsent  = "absent"
)

type Options struct {
	DataDir  string // programs live in DataDir/programs
	FleetURL string // empty refuses every release
	Token    string
	Keys     []ed25519.PublicKey
	// KeysProblem says why Keys is empty; it is the refusal detail.
	KeysProblem string
	Platform    string // default update.Platform()
	Station     string
	Socket      string // the agent's local API; empty runs programs without one
	HTTP        *http.Client
	Now         func() time.Time

	ConfirmAfter  time.Duration // default 10m
	MaxTrialExits int           // default 3
	BackoffMin    time.Duration // default 1s
	BackoffMax    time.Duration // default 60s
	BackoffReset  time.Duration // a run this long starts the backoff over; default 10m
	StopTimeout   time.Duration // SIGTERM to SIGKILL; default 10s
	LogMax        int64         // bytes per log file, one older file kept; default 5 MiB
	// Lines, when set, receives every line a program writes besides its log file, with which stream it came on.
	Lines func(program string, stderr bool, line []byte)
}

type Supervisor struct {
	opt    Options
	dir    string
	ctx    context.Context
	cancel context.CancelFunc
	wg     sync.WaitGroup

	mu      sync.Mutex
	st      state
	runners map[string]*runner
	busy    map[string]int       // installs and switches under way: Reconcile leaves the runner to them
	removed map[string]time.Time // stopped in this run because the desired state no longer names them
	invalid []wire.ProgramStatus
	closed  bool
}

func New(opt Options) (*Supervisor, error) {
	data, err := filepath.Abs(opt.DataDir)
	if err != nil {
		return nil, err
	}
	if opt.Socket != "" {
		if opt.Socket, err = filepath.Abs(opt.Socket); err != nil {
			return nil, err
		}
	}
	if opt.Platform == "" {
		opt.Platform = update.Platform()
	}
	if opt.HTTP == nil {
		opt.HTTP = &http.Client{Timeout: 30 * time.Minute}
	}
	if opt.Now == nil {
		opt.Now = time.Now
	}
	if opt.KeysProblem == "" && len(opt.Keys) == 0 {
		opt.KeysProblem = "no release keys configured"
	}
	opt.FleetURL = strings.TrimRight(opt.FleetURL, "/")
	def := func(d *time.Duration, v time.Duration) {
		if *d <= 0 {
			*d = v
		}
	}
	def(&opt.ConfirmAfter, 10*time.Minute)
	def(&opt.BackoffMin, time.Second)
	def(&opt.BackoffMax, time.Minute)
	def(&opt.BackoffReset, 10*time.Minute)
	def(&opt.StopTimeout, 10*time.Second)
	if opt.MaxTrialExits <= 0 {
		opt.MaxTrialExits = 3
	}
	if opt.LogMax <= 0 {
		opt.LogMax = 5 << 20
	}
	dir := filepath.Join(data, "programs")
	if err := os.MkdirAll(dir, 0o750); err != nil {
		return nil, err
	}
	// Leftovers of an install the agent did not finish.
	for _, glob := range []string{".download-*", ".unpack-*"} {
		left, _ := filepath.Glob(filepath.Join(dir, "*", glob))
		for _, p := range left {
			_ = os.RemoveAll(p)
		}
	}
	st, err := loadState(filepath.Join(dir, stateName))
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithCancel(context.Background())
	return &Supervisor{opt: opt, dir: dir, ctx: ctx, cancel: cancel, st: st,
		runners: map[string]*runner{}, busy: map[string]int{}, removed: map[string]time.Time{}}, nil
}

// Start runs the programs the last desired state named, so they run before the link to the platform is up.
func (s *Supervisor) Start() {
	s.mu.Lock()
	defer s.mu.Unlock()
	for name, p := range s.st.Programs {
		if p.Desired && p.Current != "" && s.runners[name] == nil && s.busy[name] == 0 {
			s.launch(name)
		}
	}
}

// Close stops every program and waits for running installs to end. Files and state stay for the next start.
func (s *Supervisor) Close() {
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return
	}
	s.closed = true
	s.cancel()
	stops := make([]*runner, 0, len(s.runners))
	for name, r := range s.runners {
		stops = append(stops, r)
		delete(s.runners, name)
	}
	s.mu.Unlock()
	stopAll(stops)
	s.wg.Wait()
}

func stopAll(rs []*runner) {
	var wg sync.WaitGroup
	for _, r := range rs {
		wg.Add(1)
		go func() { defer wg.Done(); r.stop() }()
	}
	wg.Wait()
}

var configKey = regexp.MustCompile(`^[A-Z0-9_]{1,64}$`)

func cleanConfig(in map[string]string) map[string]string {
	out := map[string]string{}
	for k, v := range in {
		if configKey.MatchString(k) {
			out[k] = v
		}
	}
	return out
}

// Reconcile makes the station run what specs name: it installs new releases in the background, restarts programs
// whose configuration changed and stops programs no longer named. It never waits for the network.
func (s *Supervisor) Reconcile(specs []wire.ProgramSpec) {
	var stops []*runner
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return
	}
	want := map[string]bool{}
	s.invalid = nil
	for _, spec := range specs {
		if err := release.CheckProgram(spec.Name, "0", "any"); err != nil {
			s.invalid = append(s.invalid, wire.ProgramStatus{Name: truncate(spec.Name, 64), Run: RunAbsent,
				Update: StateRefused, Detail: "invalid program name", Since: s.opt.Now().UTC()})
			continue
		}
		want[spec.Name] = true
		s.reconcileOne(spec)
	}
	for name, p := range s.st.Programs {
		if want[name] || !p.Desired {
			continue
		}
		p.Desired = false
		s.removed[name] = s.opt.Now().UTC()
		if r := s.runners[name]; r != nil {
			stops = append(stops, r)
			delete(s.runners, name)
		}
		slog.Info("program removed from the desired state; stopping it", "program", name)
	}
	s.save()
	s.mu.Unlock()
	stopAll(stops)
}

// reconcileOne handles one valid spec; s.mu is held.
func (s *Supervisor) reconcileOne(spec wire.ProgramSpec) {
	name := spec.Name
	p := s.st.Programs[name]
	if p == nil {
		p = &program{Installed: map[string]string{}}
		s.st.Programs[name] = p
	}
	p.Desired = true
	delete(s.removed, name)
	cfg := cleanConfig(spec.Config)
	p.Config = cfg
	if s.busy[name] > 0 {
		return // the install or switch in progress starts the program with the new configuration
	}
	ensure := func() { s.ensure(name) }
	rel := spec.Release
	if rel == nil {
		ensure()
		return
	}
	sha := strings.ToLower(rel.SHA256)
	if rel.Version == p.Current && p.Installed[p.Current] == sha {
		if p.Target != rel.Version {
			s.setUpdate(p, rel.Version, StateConfirmed, "")
		}
		ensure()
		return
	}
	if s.st.blocked(name, rel.Version, sha) {
		if p.Target != rel.Version {
			s.setUpdate(p, rel.Version, StateRefused, "this release failed on this station before")
		}
		ensure()
		return
	}
	if p.Trial != nil && !p.Trial.Failed {
		ensure() // one trial at a time; the next desired state offers the release again
		return
	}
	// Configuration problems are not held against the release: fixing them and restarting retries.
	switch {
	case s.opt.FleetURL == "":
		s.setUpdate(p, rel.Version, StateRefused, "programs off: FLEET_URL not configured")
		ensure()
		return
	case len(s.opt.Keys) == 0:
		s.setUpdate(p, rel.Version, StateRefused, s.opt.KeysProblem)
		ensure()
		return
	}
	detail := s.check(name, rel)
	if detail == "" && rel.Version == p.Current {
		detail = "this version is installed from other bytes; a new release needs a new version"
	}
	if detail != "" {
		s.refuse(p, name, rel, detail)
		ensure()
		return
	}
	if p.Installed[rel.Version] == sha && dirExists(s.versionDir(name, rel.Version)) {
		s.busy[name]++
		s.setUpdate(p, rel.Version, StateTrial, "")
		s.wg.Add(1)
		go func() { defer s.wg.Done(); s.switchTo(name, rel) }()
		return
	}
	ensure() // the running version keeps running while the new one downloads
	s.busy[name]++
	s.setUpdate(p, rel.Version, StateDownloading, "")
	s.wg.Add(1)
	go func() {
		defer s.wg.Done()
		err := s.install(s.ctx, name, rel)
		s.mu.Lock()
		if err != nil {
			s.idle(name)
			var r refusal
			if errors.As(err, &r) {
				s.refuse(p, name, rel, string(r))
			} else if !s.closed {
				s.setUpdate(p, rel.Version, StateFailed, err.Error())
			}
			if !s.closed && p.Desired {
				s.ensure(name)
			}
			s.save()
			s.mu.Unlock()
			return
		}
		p.Installed[rel.Version] = sha
		s.save()
		s.mu.Unlock()
		s.switchTo(name, rel)
	}()
}

// switchTo stops the running version and starts rel's on trial. The caller set busy[name].
func (s *Supervisor) switchTo(name string, rel *wire.ProgramRelease) {
	s.mu.Lock()
	p := s.st.Programs[name]
	if s.closed || !p.Desired {
		s.idle(name)
		s.save()
		s.mu.Unlock()
		return
	}
	old := s.runners[name]
	delete(s.runners, name)
	if p.Current != "" && p.Current != rel.Version && p.Trial == nil {
		p.Previous = p.Current
	}
	p.Current = rel.Version
	p.Trial = &trial{Version: rel.Version, Started: s.opt.Now().UTC()}
	s.setUpdate(p, rel.Version, StateTrial, "")
	s.save()
	s.mu.Unlock()
	if old != nil {
		old.stop()
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.idle(name)
	if !s.closed && p.Desired && s.runners[name] == nil {
		s.launch(name)
	}
}

func (s *Supervisor) idle(name string) {
	if s.busy[name]--; s.busy[name] <= 0 {
		delete(s.busy, name)
	}
}

// ensure runs the current version with the current configuration; s.mu is held.
func (s *Supervisor) ensure(name string) {
	p := s.st.Programs[name]
	r := s.runners[name]
	switch {
	case s.busy[name] > 0 || p.Current == "":
	case r == nil:
		s.launch(name)
	case r.version != p.Current || !maps.Equal(r.config, p.Config):
		s.relaunch(name)
	}
}

// relaunch restarts a running program, e.g. with a new configuration; s.mu is held.
func (s *Supervisor) relaunch(name string) {
	old := s.runners[name]
	delete(s.runners, name)
	s.busy[name]++
	s.wg.Add(1)
	go func() {
		defer s.wg.Done()
		if old != nil {
			old.stop()
		}
		s.mu.Lock()
		defer s.mu.Unlock()
		s.idle(name)
		if p := s.st.Programs[name]; !s.closed && p.Desired && p.Current != "" && s.runners[name] == nil {
			s.launch(name)
		}
	}()
}

func (s *Supervisor) refuse(p *program, name string, rel *wire.ProgramRelease, detail string) {
	s.st.block(name, rel.Version, rel.SHA256)
	s.setUpdate(p, rel.Version, StateRefused, detail)
}

func (s *Supervisor) setUpdate(p *program, target, state, detail string) {
	if p.Target == target && p.Update == state && p.Detail == detail {
		return
	}
	p.Target, p.Update, p.Detail, p.Since = target, state, detail, s.opt.Now().UTC()
	slog.Info("program update", "target", target, "state", state, "detail", detail)
}

func (s *Supervisor) save() {
	if err := durable.WriteJSON(filepath.Join(s.dir, stateName), s.st); err != nil {
		slog.Warn("programs: save state", "err", err)
	}
}

func (s *Supervisor) progDir(name string) string { return filepath.Join(s.dir, name) }
func (s *Supervisor) versionDir(name, version string) string {
	return filepath.Join(s.dir, name, version)
}

// launch starts the current version of name; s.mu is held.
func (s *Supervisor) launch(name string) {
	p := s.st.Programs[name]
	r := s.newRunner(name, p.Current, p.Config)
	s.runners[name] = r
	go r.loop()
}

// exited is called by a runner whose program exited (or did not start). It reports whether to restart it.
func (s *Supervisor) exited(r *runner, why string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed || s.runners[r.name] != r {
		return false
	}
	p := s.st.Programs[r.name]
	t := p.Trial
	if t == nil || t.Version != r.version || t.Failed {
		return true
	}
	t.Exits++
	defer s.save()
	if t.Exits <= s.opt.MaxTrialExits {
		return true
	}
	detail := fmt.Sprintf("%s exited %d times without once running %s (last: %s)", r.version, t.Exits, s.opt.ConfirmAfter, why)
	if p.Previous == "" {
		t.Failed = true
		s.setUpdate(p, r.version, StateFailed, detail+"; nothing to roll back to, restarting with backoff")
		return true
	}
	s.st.block(r.name, r.version, p.Installed[r.version])
	p.Current, p.Previous, p.Trial = p.Previous, "", nil
	s.setUpdate(p, r.version, StateRolledBack, detail+"; "+p.Current+" runs again")
	s.prune(r.name, p)
	s.launch(r.name)
	return false
}

// ranLong is called once a runner's program has run ConfirmAfter without exiting.
func (s *Supervisor) ranLong(r *runner) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed || s.runners[r.name] != r {
		return
	}
	p := s.st.Programs[r.name]
	if p.Trial == nil || p.Trial.Version != r.version {
		return
	}
	p.Trial = nil
	s.setUpdate(p, r.version, StateConfirmed, "")
	s.prune(r.name, p)
	s.save()
}

// prune removes versions other than the current and the previous one.
func (s *Supervisor) prune(name string, p *program) {
	for v := range p.Installed {
		if v != p.Current && v != p.Previous {
			delete(p.Installed, v)
			if err := os.RemoveAll(s.versionDir(name, v)); err != nil {
				slog.Warn("programs: prune", "program", name, "version", v, "err", err)
			}
		}
	}
}

func dirExists(p string) bool {
	fi, err := os.Stat(p)
	return err == nil && fi.IsDir()
}

func truncate(s string, n int) string {
	if len(s) <= n {
		return s
	}
	return s[:n]
}
