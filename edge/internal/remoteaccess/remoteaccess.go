// Package remoteaccess joins the station to the private network for one requested session at a time and forwards
// TCP port 22 on its private address to the station's own SSH server. Nothing else is reachable through it.
//
// A session ends at its until on the station's own clock, when the desired state drops or changes it, or when the
// agent stops; the node then leaves and its state directory is removed.
package remoteaccess

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"math/rand"
	"net"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/wire"
)

// Node is the station on the private network for one session.
type Node interface {
	Listen(network, addr string) (net.Listener, error)
	Close() error
}

// StartFunc brings a node up with a join answer, keeping its state in dir.
type StartFunc func(ctx context.Context, j wire.RemoteAccessJoin, dir string) (Node, error)

// JoinFunc asks the access service for a session's one-time join key.
type JoinFunc func(ctx context.Context, sessionID string) (wire.RemoteAccessJoin, error)

type Options struct {
	Enabled bool
	// OffDetail is reported when a request is refused because Enabled is false.
	OffDetail string
	Station   string
	// Dir holds a session's network state; it is removed when the session ends.
	Dir     string
	SSHAddr string
	// HostKey is the SSH server's host public key line, reported with the status while Enabled.
	HostKey string
	Join    JoinFunc
	Start   StartFunc
	// IdleTimeout closes a forwarded connection with no bytes either way for that long (default 30 minutes).
	IdleTimeout        time.Duration
	RetryMin, RetryMax time.Duration
}

const (
	StateOff       = "off"
	StateJoining   = "joining"
	StateConnected = "connected"
	StateFailed    = "failed"
	StateRefused   = "refused"
)

var (
	errUntil    = errors.New("the session's time is up")
	errReplaced = errors.New("the desired state ended the session")
	errStopping = errors.New("the agent is stopping")
)

// Manager runs the session the desired state names.
type Manager struct {
	o Options

	setMu sync.Mutex // serialises Set and Close, so one session has stopped before the next starts
	mu    sync.Mutex
	cur   *session
	state wire.RemoteAccessStatus
	shut  bool
}

type session struct {
	req    wire.RemoteAccessRequest
	cancel context.CancelCauseFunc
	done   chan struct{}
}

// New also removes any state a session left when the agent last stopped without ending it.
func New(o Options) *Manager {
	if o.OffDetail == "" {
		o.OffDetail = "remote access is off on this station"
	}
	if o.Dir != "" {
		if err := os.RemoveAll(o.Dir); err != nil {
			slog.Warn("remote access: remove state", "err", err)
		}
	}
	if o.SSHAddr == "" {
		o.SSHAddr = "127.0.0.1:22"
	}
	if o.IdleTimeout <= 0 {
		o.IdleTimeout = 30 * time.Minute
	}
	if o.RetryMin <= 0 {
		o.RetryMin = 5 * time.Second
	}
	if o.RetryMax <= 0 {
		o.RetryMax = 2 * time.Minute
	}
	return &Manager{o: o, state: wire.RemoteAccessStatus{State: StateOff}}
}

// Set applies the desired state's request; nil or an ended one ends any session. The same request again changes
// nothing, also after its session ended, so a session is never joined twice.
func (m *Manager) Set(r *wire.RemoteAccessRequest) {
	m.setMu.Lock()
	defer m.setMu.Unlock()
	m.mu.Lock()
	if m.shut {
		m.mu.Unlock()
		return
	}
	active := r != nil && time.Now().Before(r.Until)
	if !m.o.Enabled {
		if active {
			if m.state.State != StateRefused || m.state.SessionID != r.SessionID {
				slog.Warn("remote access requested but off on this station (AGENT_REMOTE_ACCESS)", "session", r.SessionID)
			}
			m.state = wire.RemoteAccessStatus{State: StateRefused, SessionID: r.SessionID, Until: r.Until,
				Detail: m.o.OffDetail}
		} else {
			m.state = wire.RemoteAccessStatus{State: StateOff}
		}
		m.mu.Unlock()
		return
	}
	cur := m.cur
	if cur != nil && r != nil && cur.req.SessionID == r.SessionID && cur.req.Until.Equal(r.Until) {
		m.mu.Unlock()
		return
	}
	m.mu.Unlock()
	if cur != nil {
		m.stop(cur, errReplaced)
	}
	if !active {
		return
	}
	m.start(*r)
}

// Close ends the session and waits until the node has left.
func (m *Manager) Close() {
	m.setMu.Lock()
	defer m.setMu.Unlock()
	m.mu.Lock()
	m.shut = true
	cur := m.cur
	m.mu.Unlock()
	if cur != nil {
		m.stop(cur, errStopping)
	}
}

func (m *Manager) stop(s *session, cause error) {
	s.cancel(cause)
	<-s.done
	m.mu.Lock()
	if m.cur == s {
		m.cur = nil
		m.state = wire.RemoteAccessStatus{State: StateOff}
	}
	m.mu.Unlock()
}

func (m *Manager) start(r wire.RemoteAccessRequest) {
	ctx, cancel := context.WithCancelCause(context.Background())
	ctx, cancelUntil := context.WithDeadlineCause(ctx, r.Until, errUntil)
	s := &session{req: r, done: make(chan struct{}), cancel: func(err error) { cancel(err); cancelUntil() }}
	m.mu.Lock()
	m.cur = s
	m.state = wire.RemoteAccessStatus{State: StateJoining, SessionID: r.SessionID, Until: r.Until}
	m.mu.Unlock()
	go m.run(ctx, s)
}

// Status is reported in heartbeats.
func (m *Manager) Status() *wire.RemoteAccessStatus {
	m.mu.Lock()
	defer m.mu.Unlock()
	st := m.state
	if m.o.Enabled {
		st.HostKey = m.o.HostKey
	}
	return &st
}

// Health is the remote-access component: not ok only while joining fails.
func (m *Manager) Health() wire.ComponentHealth {
	st := m.Status()
	c := wire.ComponentHealth{Name: "remote-access", OK: st.State != StateFailed, Detail: st.State, Reported: time.Now().UTC()}
	switch st.State {
	case StateJoining:
		c.Detail = "joining for session " + st.SessionID
	case StateConnected:
		c.Detail = "connected until " + st.Until.UTC().Format(time.RFC3339)
	case StateFailed, StateRefused:
		c.Detail = st.Detail
	}
	return c
}

func (m *Manager) setState(s *session, state, detail string, until time.Time) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.cur == s {
		m.state = wire.RemoteAccessStatus{State: state, SessionID: s.req.SessionID, Until: until, Detail: detail}
	}
}

func (m *Manager) run(ctx context.Context, s *session) {
	defer close(s.done)
	id := s.req.SessionID
	wait := m.o.RetryMin
	for {
		m.setState(s, StateJoining, "", s.req.Until)
		err := m.connect(ctx, s)
		if err == nil || ctx.Err() != nil {
			break
		}
		m.setState(s, StateFailed, err.Error(), s.req.Until)
		retry := wait + time.Duration(rand.Int63n(int64(wait)/4+1))
		slog.Warn("remote access: joining failed; retrying", "session", id, "err", err, "retry_in", retry.Round(time.Second))
		select {
		case <-ctx.Done():
		case <-time.After(retry):
		}
		if ctx.Err() != nil {
			break
		}
		wait = min(wait*2, m.o.RetryMax)
	}
	if err := os.RemoveAll(m.o.Dir); err != nil {
		slog.Warn("remote access: remove state", "err", err)
	}
	m.setState(s, StateOff, "", time.Time{})
}

// connect joins, forwards until the session ends and leaves. It returns nil once the session is over and an error
// when joining should be tried again.
func (m *Manager) connect(ctx context.Context, s *session) error {
	id := s.req.SessionID
	jctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	j, err := m.o.Join(jctx, id)
	cancel()
	if err != nil {
		return fmt.Errorf("join: %w", err)
	}
	if j.AuthKey == "" || j.LoginServer == "" {
		return errors.New("join: the answer has no key or login server")
	}
	if j.Hostname == "" {
		j.Hostname = "station-" + strings.ToLower(m.o.Station)
	}
	until := s.req.Until
	if !j.Until.IsZero() && j.Until.Before(until) {
		until = j.Until
		var stop context.CancelFunc
		ctx, stop = context.WithDeadlineCause(ctx, until, errUntil)
		defer stop()
	}
	if err := os.RemoveAll(m.o.Dir); err != nil {
		return err
	}
	if err := os.MkdirAll(m.o.Dir, 0o700); err != nil {
		return err
	}
	uctx, cancel := context.WithTimeout(ctx, 2*time.Minute)
	node, err := m.o.Start(uctx, j, m.o.Dir)
	cancel()
	if err != nil {
		return fmt.Errorf("start: %s", strings.ReplaceAll(err.Error(), j.AuthKey, "[redacted]"))
	}
	ln, err := node.Listen("tcp", ":22")
	if err != nil {
		node.Close()
		return fmt.Errorf("listen: %w", err)
	}
	slog.Warn("remote access: joined the private network", "session", id, "hostname", j.Hostname, "until", until.UTC(),
		"forward_to", m.o.SSHAddr)
	m.setState(s, StateConnected, "", until)
	serveErr := m.serve(ctx, ln)
	ln.Close()
	if err := node.Close(); err != nil {
		slog.Debug("remote access: node close", "err", err)
	}
	if ctx.Err() == nil {
		slog.Warn("remote access: left the private network", "session", id, "reason", serveErr)
		return fmt.Errorf("listener: %w", serveErr)
	}
	slog.Warn("remote access: left the private network", "session", id, "reason", context.Cause(ctx).Error())
	return nil
}

func (m *Manager) serve(ctx context.Context, ln net.Listener) error {
	stop := context.AfterFunc(ctx, func() { ln.Close() })
	defer stop()
	var wg sync.WaitGroup
	defer wg.Wait()
	for {
		c, err := ln.Accept()
		if err != nil {
			return err
		}
		wg.Add(1)
		go func() {
			defer wg.Done()
			m.forward(ctx, c)
		}()
	}
}
