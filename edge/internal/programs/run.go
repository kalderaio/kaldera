package programs

import (
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/openkaldera/kaldera/shared/release"
)

// runner keeps one version of one program running until stop.
type runner struct {
	s       *Supervisor
	name    string
	version string
	dir     string
	config  map[string]string
	quit    chan struct{}
	done    chan struct{}
	once    sync.Once

	mu       sync.Mutex
	run      string
	detail   string
	since    time.Time
	restarts int
}

func (s *Supervisor) newRunner(name, version string, config map[string]string) *runner {
	return &runner{s: s, name: name, version: version, dir: s.versionDir(name, version), config: config,
		quit: make(chan struct{}), done: make(chan struct{}), run: RunRunning, since: s.opt.Now().UTC()}
}

func (r *runner) stop() {
	r.once.Do(func() { close(r.quit) })
	<-r.done
}

func (r *runner) set(run, detail string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.run != run {
		r.since = r.s.opt.Now().UTC()
	}
	r.run, r.detail = run, detail
}

func (r *runner) snapshot() (run, detail string, since time.Time, restarts int) {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.run, r.detail, r.since, r.restarts
}

func (r *runner) loop() {
	defer close(r.done)
	opt := r.s.opt
	log := &rotLog{path: filepath.Join(r.s.progDir(r.name), "log"), max: opt.LogMax}
	defer log.Close()
	wait := opt.BackoffMin
	for {
		started := time.Now()
		why, stopped := r.runOnce(log)
		if stopped {
			r.set(RunStopped, "")
			return
		}
		if time.Since(started) >= opt.BackoffReset {
			wait = opt.BackoffMin
		}
		fmt.Fprintf(log, "--- kaldera: %s %s %s; restarting in %s\n", r.name, r.version, why, wait.Round(time.Millisecond))
		slog.Warn("program exited", "program", r.name, "version", r.version, "why", why, "restart_in", wait)
		if !r.s.exited(r, why) {
			r.set(RunStopped, "")
			return
		}
		r.set(RunBackoff, why)
		select {
		case <-time.After(wait):
		case <-r.quit:
			r.set(RunStopped, "")
			return
		}
		wait = min(wait*2, opt.BackoffMax)
		r.mu.Lock()
		r.restarts++
		r.mu.Unlock()
	}
}

// runOnce starts the program and waits for it to exit (why) or for stop (stopped).
func (r *runner) runOnce(log *rotLog) (why string, stopped bool) {
	select {
	case <-r.quit:
		return "", true
	default:
	}
	cmd, err := r.command()
	if err != nil {
		return "did not start: " + err.Error(), false
	}
	cmd.Stdout, cmd.Stderr = log, log
	if lines := r.s.opt.Lines; lines != nil {
		out := &lineTap{w: log, maxLine: 8 << 10, emit: func(l []byte) { lines(r.name, false, l) }}
		errs := &lineTap{w: log, maxLine: 8 << 10, emit: func(l []byte) { lines(r.name, true, l) }}
		cmd.Stdout, cmd.Stderr = out, errs
		defer out.flush()
		defer errs.flush()
	}
	fmt.Fprintf(log, "--- kaldera: starting %s %s\n", r.name, r.version)
	if err := cmd.Start(); err != nil {
		return "did not start: " + err.Error(), false
	}
	pid := cmd.Process.Pid
	detail := ""
	if r.s.opt.Socket == "" {
		detail = "the agent's local API is off (AGENT_SOCKET=off); the program cannot reach the agent"
	}
	r.set(RunRunning, detail)
	confirm := time.AfterFunc(r.s.opt.ConfirmAfter, func() { r.s.ranLong(r) })
	defer confirm.Stop()
	exited := make(chan error, 1)
	go func() { exited <- cmd.Wait() }()
	select {
	case err = <-exited:
		_ = syscall.Kill(-pid, syscall.SIGKILL) // whatever it left behind in its group
		if err == nil {
			return "exited", false
		}
		return err.Error(), false
	case <-r.quit:
	}
	confirm.Stop()
	_ = syscall.Kill(-pid, syscall.SIGTERM)
	select {
	case <-exited:
	case <-time.After(r.s.opt.StopTimeout):
		slog.Warn("program did not stop in time; killing it", "program", r.name, "timeout", r.s.opt.StopTimeout)
		_ = syscall.Kill(-pid, syscall.SIGKILL)
		<-exited
	}
	_ = syscall.Kill(-pid, syscall.SIGKILL)
	fmt.Fprintf(log, "--- kaldera: stopped %s %s\n", r.name, r.version)
	return "", true
}

// command builds the program's process from the manifest it was installed with: what it runs comes only from the
// signed bundle.
func (r *runner) command() (*exec.Cmd, error) {
	b, err := os.ReadFile(filepath.Join(r.dir, release.ManifestFile))
	if err != nil {
		return nil, err
	}
	var m release.Manifest
	if err := json.Unmarshal(b, &m); err != nil {
		return nil, fmt.Errorf("manifest: %w", err)
	}
	if err := m.Check(); err != nil {
		return nil, err
	}
	if m.Name != r.name || m.Version != r.version {
		return nil, errors.New("manifest does not match the installed release")
	}
	path, err := resolve(r.dir, m.Command[0])
	if err != nil {
		return nil, err
	}
	cmd := &exec.Cmd{Path: path, Args: m.Command, Dir: r.dir, Env: r.s.env(r.name, r.version, r.config),
		SysProcAttr: &syscall.SysProcAttr{Setpgid: true}, WaitDelay: 2 * time.Second}
	return cmd, nil
}

// resolve finds ./x in the program's directory and anything else without a slash on PATH.
func resolve(dir, c string) (string, error) {
	switch {
	case filepath.IsAbs(c):
		return c, nil
	case strings.Contains(c, "/"):
		p := filepath.Join(dir, c)
		if rel, err := filepath.Rel(dir, p); err != nil || rel == ".." || strings.HasPrefix(rel, "../") {
			return "", fmt.Errorf("command %q leaves the program's directory", c)
		}
		return p, nil
	default:
		return exec.LookPath(c)
	}
}

// env is all a program gets from the agent: never its token or other settings.
func (s *Supervisor) env(name, version string, config map[string]string) []string {
	var env []string
	for _, k := range []string{"PATH", "HOME", "LANG", "TZ"} {
		if v, ok := os.LookupEnv(k); ok {
			env = append(env, k+"="+v)
		} else if k == "PATH" {
			env = append(env, "PATH=/usr/local/bin:/usr/bin:/bin")
		}
	}
	if s.opt.Socket != "" {
		env = append(env, "KALDERA_AGENT_SOCKET="+s.opt.Socket)
	}
	env = append(env, "KALDERA_PROGRAM="+name, "KALDERA_PROGRAM_VERSION="+version, "KALDERA_STATION="+s.opt.Station)
	keys := make([]string, 0, len(config))
	for k := range config {
		if configKey.MatchString(k) && !strings.ContainsRune(config[k], 0) {
			keys = append(keys, k)
		}
	}
	slices.Sort(keys)
	for _, k := range keys {
		env = append(env, "KALDERA_CONFIG_"+k+"="+config[k])
	}
	return env
}
