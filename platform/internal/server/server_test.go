package server

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/version"
)

func TestMiddlewareRecoversAndTags(t *testing.T) {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /boom", func(http.ResponseWriter, *http.Request) { panic("boom") })
	mux.HandleFunc("GET /id", func(w http.ResponseWriter, r *http.Request) { io.WriteString(w, RequestID(r.Context())) })
	h := Middleware("test", mux)

	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest("GET", "/boom", nil))
	if rec.Code != 500 || rec.Header().Get("X-Request-Id") == "" {
		t.Fatalf("panic: %d %q", rec.Code, rec.Header().Get("X-Request-Id"))
	}
	req := httptest.NewRequest("GET", "/id", nil)
	req.Header.Set("X-Request-Id", "abc-123")
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Body.String() != "abc-123" {
		t.Fatalf("request id %q", rec.Body.String())
	}
	req.Header.Set("X-Request-Id", "bad id\nwith newline")
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if strings.Contains(rec.Body.String(), "\n") || rec.Body.String() == "" {
		t.Fatalf("unsafe request id accepted: %q", rec.Body.String())
	}
}

func TestReadinessAndDrain(t *testing.T) {
	ln, _ := net.Listen("tcp", "127.0.0.1:0")
	addr := ln.Addr().String()
	ln.Close()
	stop, cancel := context.WithCancel(context.Background())
	var dbDown atomic.Bool
	done := make(chan error, 1)
	go func() {
		done <- RunWith(Options{Name: "t", Addr: addr, Stop: stop, DrainDelay: 300 * time.Millisecond,
			Ready: []Check{{Name: "db", Func: func(context.Context) error {
				if dbDown.Load() {
					return errors.New("down")
				}
				return nil
			}}}}, http.NewServeMux())
	}()
	get := func(p string) int {
		resp, err := http.Get("http://" + addr + p)
		if err != nil {
			return 0
		}
		resp.Body.Close()
		return resp.StatusCode
	}
	for i := 0; i < 50 && get("/healthz") != 200; i++ {
		time.Sleep(20 * time.Millisecond)
	}
	if get("/readyz") != 200 {
		t.Fatal("not ready")
	}
	dbDown.Store(true)
	if get("/readyz") != 503 || get("/healthz") != 200 {
		t.Fatal("a failed dependency must fail readiness, not liveness")
	}
	dbDown.Store(false)
	cancel()
	time.Sleep(100 * time.Millisecond)
	if code := get("/readyz"); code != 503 {
		t.Fatalf("readiness while draining: %d", code)
	}
	if err := <-done; err != nil {
		t.Fatal(err)
	}
}

func TestVersionOnReadinessAndVersion(t *testing.T) {
	t.Setenv("KALDERA_RELEASE", "1.4.2")
	old := version.Inputs
	version.Inputs = "sha256:abc"
	defer func() { version.Inputs = old }()
	ln, _ := net.Listen("tcp", "127.0.0.1:0")
	addr := ln.Addr().String()
	ln.Close()
	stop, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- RunWith(Options{Name: "t", Addr: addr, Stop: stop}, http.NewServeMux()) }()
	var resp *http.Response
	var err error
	for i := 0; i < 50; i++ {
		if resp, err = http.Get("http://" + addr + "/version"); err == nil {
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	if err != nil {
		t.Fatal(err)
	}
	var got version.Info
	_ = json.NewDecoder(resp.Body).Decode(&got)
	resp.Body.Close()
	if got.Release != "1.4.2" || got.Inputs != "sha256:abc" || resp.Header.Get(version.Header) != "1.4.2" {
		t.Fatalf("/version: %+v %q", got, resp.Header.Get(version.Header))
	}
	resp, err = http.Get("http://" + addr + "/readyz")
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.Header.Get(version.Header) != "1.4.2" {
		t.Fatalf("/readyz version header %q", resp.Header.Get(version.Header))
	}
	cancel()
	if err := <-done; err != nil {
		t.Fatal(err)
	}
}

func TestRefuseDevSecret(t *testing.T) {
	t.Setenv("KALDERA_ENV", "")
	if RefuseDevSecret("x", "dev-admin-1") != nil {
		t.Fatal("refused outside production")
	}
	t.Setenv("KALDERA_ENV", "production")
	if RefuseDevSecret("x", "postgres://iam:iam-dev@db/iam") == nil {
		t.Fatal("accepted a dev credential in production")
	}
	if RefuseDevSecret("x", "s3cr3t-from-vault") != nil {
		t.Fatal("refused a real credential")
	}
}
