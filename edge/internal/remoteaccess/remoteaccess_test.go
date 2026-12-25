package remoteaccess

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/wire"
	"github.com/openkaldera/kaldera/edge/internal/uplink"
)

// fakeNet stands in for the private network: each node listens on a local port.
type fakeNet struct {
	mu        sync.Mutex
	starts    []wire.RemoteAccessJoin
	dirs      []string
	nodes     []*fakeNode
	active    int
	maxActive int
	failStart error
}

type fakeNode struct {
	net    *fakeNet
	mu     sync.Mutex
	ln     net.Listener
	closed bool
}

func (f *fakeNet) start(_ context.Context, j wire.RemoteAccessJoin, dir string) (Node, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.failStart != nil {
		return nil, f.failStart
	}
	if _, err := os.Stat(dir); err != nil {
		return nil, err
	}
	f.starts = append(f.starts, j)
	f.dirs = append(f.dirs, dir)
	n := &fakeNode{net: f}
	f.nodes = append(f.nodes, n)
	f.active++
	f.maxActive = max(f.maxActive, f.active)
	return n, nil
}

func (n *fakeNode) Listen(network, addr string) (net.Listener, error) {
	if network != "tcp" || addr != ":22" {
		return nil, errors.New("unexpected listen " + network + " " + addr)
	}
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	n.mu.Lock()
	n.ln = ln
	n.mu.Unlock()
	return ln, err
}

func (n *fakeNode) Close() error {
	n.mu.Lock()
	defer n.mu.Unlock()
	if !n.closed {
		n.closed = true
		n.net.mu.Lock()
		n.net.active--
		n.net.mu.Unlock()
	}
	return nil
}

func (n *fakeNode) addr() string {
	n.mu.Lock()
	defer n.mu.Unlock()
	if n.ln == nil {
		return ""
	}
	return n.ln.Addr().String()
}

func (n *fakeNode) isClosed() bool {
	n.mu.Lock()
	defer n.mu.Unlock()
	return n.closed
}

func (f *fakeNet) started() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.starts)
}

func (f *fakeNet) node(i int) *fakeNode {
	f.mu.Lock()
	defer f.mu.Unlock()
	if i >= len(f.nodes) {
		return nil
	}
	return f.nodes[i]
}

// joinServer is the access service's join endpoint.
type joinServer struct {
	*httptest.Server
	calls atomic.Int32
	fail  atomic.Bool
	mu    sync.Mutex
	paths []string
	auth  []string
}

func newJoinServer(t *testing.T) *joinServer {
	j := &joinServer{}
	j.Server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		j.calls.Add(1)
		j.mu.Lock()
		j.paths = append(j.paths, r.Method+" "+r.URL.EscapedPath())
		j.auth = append(j.auth, r.Header.Get("Authorization"))
		j.mu.Unlock()
		if j.fail.Load() {
			http.Error(w, "headscale unavailable", http.StatusServiceUnavailable)
			return
		}
		_ = json.NewEncoder(w).Encode(wire.RemoteAccessJoin{AuthKey: "tskey-auth-secret", LoginServer: "https://hs.example",
			Hostname: "station-st01", Until: time.Now().Add(2 * time.Hour)})
	}))
	t.Cleanup(j.Close)
	return j
}

// fakeSSHD answers each connection with "echo:" and what it read, once the client half-closes.
func fakeSSHD(t *testing.T) string {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { ln.Close() })
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			go func() {
				defer c.Close()
				b, _ := io.ReadAll(c)
				_, _ = c.Write(append([]byte("echo:"), b...))
			}()
		}
	}()
	return ln.Addr().String()
}

func newManager(t *testing.T, enabled bool, js *joinServer, fn *fakeNet, sshd string) (*Manager, string) {
	dir := filepath.Join(t.TempDir(), "remote-access")
	client := uplink.New("", "", "ST01", "device-token")
	client.AccessURL = js.URL
	m := New(Options{Enabled: enabled, Station: "ST01", Dir: dir, SSHAddr: sshd, Join: client.JoinRemoteAccess,
		Start: fn.start, RetryMin: 20 * time.Millisecond, RetryMax: 50 * time.Millisecond})
	t.Cleanup(m.Close)
	return m, dir
}

func waitFor(t *testing.T, what string, cond func() bool) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for !cond() {
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for %s", what)
		}
		time.Sleep(5 * time.Millisecond)
	}
}

func state(m *Manager) string { return m.Status().State }

func TestSessionStartsForwardsAndEndsWhenCleared(t *testing.T) {
	js, fn := newJoinServer(t), &fakeNet{}
	m, dir := newManager(t, true, js, fn, fakeSSHD(t))
	if st := m.Status(); st.State != StateOff || !m.Health().OK {
		t.Fatalf("initial %+v", st)
	}
	until := time.Now().Add(time.Hour).Truncate(time.Second)
	m.Set(&wire.RemoteAccessRequest{SessionID: "ag-0123", Until: until})
	waitFor(t, "connected", func() bool { return state(m) == StateConnected })
	if st := m.Status(); st.SessionID != "ag-0123" || !st.Until.Equal(until) || !m.Health().OK {
		t.Fatalf("connected %+v %+v", st, m.Health())
	}
	js.mu.Lock()
	if js.paths[0] != "POST /v1/access/station-sessions/ag-0123/join" || js.auth[0] != "Bearer device-token" {
		t.Errorf("join %v %v", js.paths, js.auth)
	}
	js.mu.Unlock()
	fn.mu.Lock()
	if j := fn.starts[0]; j.AuthKey != "tskey-auth-secret" || j.LoginServer != "https://hs.example" || j.Hostname != "station-st01" || fn.dirs[0] != dir {
		t.Errorf("start %+v in %s", j, fn.dirs[0])
	}
	fn.mu.Unlock()

	addr := fn.node(0).addr()
	for i := 0; i < 2; i++ {
		c, err := net.Dial("tcp", addr)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := c.Write([]byte("SSH-2.0-test")); err != nil {
			t.Fatal(err)
		}
		c.(*net.TCPConn).CloseWrite()
		c.SetReadDeadline(time.Now().Add(5 * time.Second))
		b, err := io.ReadAll(c)
		c.Close()
		if err != nil || string(b) != "echo:SSH-2.0-test" {
			t.Fatalf("forwarded %q %v", b, err)
		}
	}

	m.Set(&wire.RemoteAccessRequest{SessionID: "ag-0123", Until: until})
	if js.calls.Load() != 1 {
		t.Fatalf("the same request joined again: %d", js.calls.Load())
	}
	m.Set(nil)
	if st := m.Status(); st.State != StateOff {
		t.Fatalf("after clear %+v", st)
	}
	if !fn.node(0).isClosed() {
		t.Fatal("node still up")
	}
	if _, err := os.Stat(dir); !os.IsNotExist(err) {
		t.Fatalf("state dir left: %v", err)
	}
	if _, err := net.DialTimeout("tcp", addr, time.Second); err == nil {
		t.Fatal("still listening after the session ended")
	}
}

func TestRefusedWhenOff(t *testing.T) {
	js, fn := newJoinServer(t), &fakeNet{}
	m, _ := newManager(t, false, js, fn, fakeSSHD(t))
	m.Set(&wire.RemoteAccessRequest{SessionID: "ag-1", Until: time.Now().Add(time.Hour)})
	time.Sleep(50 * time.Millisecond)
	st := m.Status()
	if st.State != StateRefused || st.SessionID != "ag-1" || st.Detail != "remote access is off on this station" {
		t.Fatalf("%+v", st)
	}
	if h := m.Health(); !h.OK || h.Name != "remote-access" {
		t.Fatalf("health %+v", h)
	}
	if js.calls.Load() != 0 || fn.started() != 0 {
		t.Fatal("joined while off")
	}
	m.Set(nil)
	if st := m.Status(); st.State != StateOff {
		t.Fatalf("after clear %+v", st)
	}
}

func TestEndsAtUntilWithThePlatformUnreachable(t *testing.T) {
	js, fn := newJoinServer(t), &fakeNet{}
	m, dir := newManager(t, true, js, fn, fakeSSHD(t))
	req := &wire.RemoteAccessRequest{SessionID: "ag-2", Until: time.Now().Add(400 * time.Millisecond)}
	m.Set(req)
	waitFor(t, "connected", func() bool { return state(m) == StateConnected })
	js.Close()
	addr := fn.node(0).addr()
	idle, err := net.Dial("tcp", addr)
	if err != nil {
		t.Fatal(err)
	}
	defer idle.Close()
	waitFor(t, "off at until", func() bool { return state(m) == StateOff })
	if time.Now().Before(req.Until) {
		t.Fatal("ended before until")
	}
	waitFor(t, "node closed", fn.node(0).isClosed)
	idle.SetReadDeadline(time.Now().Add(2 * time.Second))
	if _, err := idle.Read(make([]byte, 1)); !errors.Is(err, io.EOF) {
		t.Fatalf("open connection not closed at until: %v", err)
	}
	if _, err := os.Stat(dir); !os.IsNotExist(err) {
		t.Fatalf("state dir left: %v", err)
	}
	m.Set(req)
	time.Sleep(50 * time.Millisecond)
	if js.calls.Load() != 1 || fn.started() != 1 {
		t.Fatalf("joined again after the session ended: %d", js.calls.Load())
	}
}

func TestOneSessionAtATime(t *testing.T) {
	js, fn := newJoinServer(t), &fakeNet{}
	m, _ := newManager(t, true, js, fn, fakeSSHD(t))
	m.Set(&wire.RemoteAccessRequest{SessionID: "ag-a", Until: time.Now().Add(time.Hour)})
	waitFor(t, "a connected", func() bool { return state(m) == StateConnected })
	m.Set(&wire.RemoteAccessRequest{SessionID: "ag-b", Until: time.Now().Add(time.Hour)})
	waitFor(t, "b connected", func() bool { st := m.Status(); return st.State == StateConnected && st.SessionID == "ag-b" })
	fn.mu.Lock()
	maxActive := fn.maxActive
	fn.mu.Unlock()
	if maxActive != 1 || fn.started() != 2 || !fn.node(0).isClosed() {
		t.Fatalf("max %d nodes at once, %d started", maxActive, fn.started())
	}
}

func TestJoinFailureRetriesUntilUntil(t *testing.T) {
	js, fn := newJoinServer(t), &fakeNet{}
	js.fail.Store(true)
	m, _ := newManager(t, true, js, fn, fakeSSHD(t))
	m.Set(&wire.RemoteAccessRequest{SessionID: "ag-3", Until: time.Now().Add(500 * time.Millisecond)})
	waitFor(t, "failed", func() bool { return state(m) == StateFailed })
	if h := m.Health(); h.OK || h.Detail == "" {
		t.Fatalf("health %+v", h)
	}
	waitFor(t, "a retry", func() bool { return js.calls.Load() >= 3 })
	waitFor(t, "off at until", func() bool { return state(m) == StateOff })
	n := js.calls.Load()
	time.Sleep(150 * time.Millisecond)
	if js.calls.Load() != n || fn.started() != 0 {
		t.Fatalf("retried after until: %d then %d", n, js.calls.Load())
	}
	if !m.Health().OK {
		t.Fatal("not ok after the session ended")
	}
}

func TestStartFailureHidesTheKey(t *testing.T) {
	js, fn := newJoinServer(t), &fakeNet{failStart: errors.New("control refused tskey-auth-secret")}
	m, _ := newManager(t, true, js, fn, fakeSSHD(t))
	m.Set(&wire.RemoteAccessRequest{SessionID: "ag-4", Until: time.Now().Add(time.Hour)})
	waitFor(t, "failed", func() bool { return state(m) == StateFailed })
	if d := m.Status().Detail; d != "start: control refused [redacted]" {
		t.Fatalf("detail %q", d)
	}
}

func TestCloseEndsTheSession(t *testing.T) {
	js, fn := newJoinServer(t), &fakeNet{}
	m, dir := newManager(t, true, js, fn, fakeSSHD(t))
	m.Set(&wire.RemoteAccessRequest{SessionID: "ag-5", Until: time.Now().Add(time.Hour)})
	waitFor(t, "connected", func() bool { return state(m) == StateConnected })
	m.Close()
	if !fn.node(0).isClosed() || state(m) != StateOff {
		t.Fatal("close left the session up")
	}
	if _, err := os.Stat(dir); !os.IsNotExist(err) {
		t.Fatalf("state dir left: %v", err)
	}
	m.Set(&wire.RemoteAccessRequest{SessionID: "ag-6", Until: time.Now().Add(time.Hour)})
	if fn.started() != 1 {
		t.Fatal("started after close")
	}
}

func TestIdleConnectionIsClosed(t *testing.T) {
	js, fn := newJoinServer(t), &fakeNet{}
	m, _ := newManager(t, true, js, fn, fakeSSHD(t))
	m.o.IdleTimeout = 100 * time.Millisecond
	m.Set(&wire.RemoteAccessRequest{SessionID: "ag-7", Until: time.Now().Add(time.Hour)})
	waitFor(t, "connected", func() bool { return state(m) == StateConnected })
	c, err := net.Dial("tcp", fn.node(0).addr())
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	start := time.Now()
	c.SetReadDeadline(time.Now().Add(3 * time.Second))
	if _, err := c.Read(make([]byte, 1)); !errors.Is(err, io.EOF) {
		t.Fatalf("idle connection: %v", err)
	}
	if d := time.Since(start); d < 100*time.Millisecond {
		t.Fatalf("closed after %s, before the idle timeout", d)
	}
}

func TestHostKeyReportedOnlyWhenOn(t *testing.T) {
	const key = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIEVoQh+I1EjDzNK40DdQOXbEMzghbY5POwbOMUNq0DpS"
	on := New(Options{Enabled: true, Station: "ST01", HostKey: key})
	off := New(Options{Station: "ST01", HostKey: key})
	if on.Status().HostKey != key || off.Status().HostKey != "" {
		t.Fatalf("on %+v, off %+v", on.Status(), off.Status())
	}
}
